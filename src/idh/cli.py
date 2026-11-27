from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import select
import socket
import sys
import tempfile
import threading
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.client import HTTPConnection, HTTPException
from importlib.resources import files
from pathlib import Path
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit

from . import __version__
from .contract import DEVICE_PRODUCT_CONTRACT, device_contract_matches
from .device_api import DeviceClient, DeviceError, read_json_bytes, DEVICE_RPC_TIMEOUT_SECONDS
from .application import ARCHIVE_BUDGET, ApplicationService
from .archive_export import export_archive_file
from .dump_transport import request_dump, valid_generation
from .device_mcp import DeviceMCPServer
from .config import (
    clear_endpoints,
    config_path,
    load_saved_endpoints,
    load_selected,
    remove_endpoint,
    replace_endpoint,
    save_endpoint,
    save_selected,
)
from .gateway import (
    GatewayServer,
    TransparentProxy,
    inventory,
    is_mutating_tool,
    resolve_target,
    serve_stdio,
)
from .http_mcp import MCPHTTPClient, MCPTransportError, probe_endpoint
from .device_identity import panel_device_record, connection_label
from .config import rename_endpoint

from .models import AppEndpoint
from .panel_tools import write_webkit_probe, AdvancedToolError, read_advanced
from .prompts import maybe_update_prompts
from .selfupdate import (
    check_for_update,
    detect_install_method,
    maybe_auto_update,
    run_upgrade,
)
from .settings import load_settings, update_settings
from .status import status
from .usbmux import UsbMuxError, resolve_endpoint, usb_endpoint, usbmux_devices

PROBE_TIMEOUT = 3.0


class UsageError(Exception):
    """The command line is missing a selector or a credential."""


def _manual_endpoints(values: Sequence[str], *, include_saved: bool = True) -> list[AppEndpoint]:
    endpoints = list(load_saved_endpoints()) if include_saved else []
    seen = {endpoint.connection_id.casefold() for endpoint in endpoints}
    for value in values:
        if value == "usb" or value.startswith("usb:"):
            manual = _pick_usb_endpoint(value[4:] or None)
        else:
            manual = AppEndpoint.from_url(value)
        key = manual.connection_id.casefold()
        if key in seen:
            continue
        endpoints.append(manual)
        seen.add(key)
    return endpoints


def _pick_usb_endpoint(udid: str | None = None) -> AppEndpoint:
    """frida -U 等价入口：usb 或 usb:<udid>。单设备免选，多设备按 udid 选。"""
    try:
        devices = usbmux_devices()
    except UsbMuxError as exc:
        raise ValueError(f"cannot reach usbmuxd: {exc}") from exc
    if udid:
        matches = [device for device in devices if device["udid"].casefold() == udid.casefold()]
        if not matches:
            raise ValueError(f"usb device not attached: {udid}")
    elif len(devices) == 1:
        matches = devices
    elif not devices:
        raise ValueError("no USB devices attached")
    else:
        lines = "\n".join(f"  {device['udid']}" for device in devices)
        raise ValueError(f"multiple USB devices attached; use usb:<udid>\n{lines}")
    return usb_endpoint(matches[0]["udid"])


def _probed_endpoints(endpoints: Sequence[AppEndpoint], *, timeout: float = 1.0) -> list[AppEndpoint]:
    if not endpoints:
        return []
    with ThreadPoolExecutor(max_workers=min(8, len(endpoints))) as pool:
        return list(pool.map(lambda e: probe_endpoint(resolve_endpoint(e), timeout=timeout), endpoints))


def _reconnect_endpoint(entry: AppEndpoint, *, timeout: float = 5.0) -> AppEndpoint:
    """重连一台已保存设备：重新解析转发地址并探活，地址漂移时原地改写保存项。

    USB 的 loopback 转发口在设备重新挂载后会变，所以探活必须走 resolve_endpoint；
    解析出的地址和保存项不一致时用一次写入替换，避免保存项一直指向已经退出的端口。
    面板与 CLI 共用这一处实现，两边看到的是同一份结果。
    """
    probed = probe_endpoint(resolve_endpoint(entry), timeout=timeout)
    if probed.connection_id.casefold() != entry.connection_id.casefold():
        replace_endpoint(entry.connection_id, probed)
    return probed


def _saved_devices() -> list[AppEndpoint]:
    return [entry for entry in load_saved_endpoints() if entry.kind != "app"]


def _resolve_saved_device(target: str | None, *, command: str) -> AppEndpoint:
    """在已保存设备里定位一台（不要求在线——重连正是为了把离线的捞回来）。"""
    saved = _saved_devices()
    if not saved:
        raise SystemExit(f"idh: no saved device for {command}; run: idh connect <device IP>:8088")
    if target and target.strip():
        matches = [entry for entry in saved if _address_matches(entry, target)]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise SystemExit(
                f"idh: {target} matches multiple saved devices; pass one address or connection id\n"
                + "\n".join(f"  {_endpoint_label(entry)}" for entry in matches)
            )
        raise SystemExit(
            f"idh: no saved device matches {target}\n"
            + "\n".join(f"  {_endpoint_label(entry)}" for entry in saved)
        )
    selected = load_selected()
    if selected:
        for entry in saved:
            if entry.connection_id.casefold() == selected.casefold():
                return entry
    if len(saved) == 1:
        return saved[0]
    raise SystemExit(
        f"idh: {len(saved)} saved devices; specify one\n"
        + "\n".join(f"  {_endpoint_label(entry)}" for entry in saved)
    )


def _endpoint_label(endpoint: AppEndpoint) -> str:
    kind = endpoint.kind or "unrecognized"
    name = "idhjd" if endpoint.kind == "device" else endpoint.app_name
    return f"{endpoint.key}: {endpoint.primary_address}:{endpoint.port} ({kind}, {name})"


def _address_matches(endpoint: AppEndpoint, value: str) -> bool:
    folded = value.strip().casefold()
    return folded in {
        f"{endpoint.primary_address}:{endpoint.port}".casefold(),
        endpoint.base_url.casefold(),
        endpoint.connection_id.casefold(),
        endpoint.key.casefold(),
    }


def _resolve_device(
    endpoints: Sequence[AppEndpoint], target: str | None, *, command: str
) -> AppEndpoint:
    """解析一条连接。地址、连接 ID 或 App 的 bundle 都可以。未指定时只用唯一在线连接。"""
    probed = _probed_endpoints(endpoints)
    if target and target.strip():
        matches = [endpoint for endpoint in probed if _address_matches(endpoint, target)]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise SystemExit(
                f"idh: {target} matches multiple connections; pass one address or connection id\n"
                + "\n".join(f"  {_endpoint_label(endpoint)}" for endpoint in matches)
            )
        try:
            return resolve_target(probed, target)
        except LookupError as exc:
            raise SystemExit(f"idh: {exc}") from exc
    online = [endpoint for endpoint in probed if endpoint.properties.get("status") == "online"]
    if len(online) == 1:
        return online[0]
    if len(online) > 1:
        raise SystemExit(
            f"idh: {len(online)} connections online; specify an address or connection id\n"
            + "\n".join(f"  {_endpoint_label(endpoint)}" for endpoint in online)
        )
    offline = ", ".join(endpoint.base_url for endpoint in probed) or "none saved"
    raise SystemExit(
        f"idh: no online connection for {command} ({offline})\n"
        f"  idh connect <device IP>:8088"
    )


def _device_client(endpoint: AppEndpoint) -> DeviceClient:
    return DeviceClient(resolve_endpoint(endpoint))


def _serve_device_session(endpoint: AppEndpoint) -> int:
    application = ApplicationService(_device_client(endpoint))
    serve_stdio(DeviceMCPServer(application).handle)
    return 0


def _add_endpoint_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--endpoint",
        action="append",
        default=[],
        metavar="URL",
        help="add an HTTP endpoint manually; repeatable",
    )
    parser.add_argument("--no-saved", action="store_true", help="ignore addresses saved by idh connect for this run")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="idh", description="IOSDecryptHub connection & MCP gateway")
    parser.add_argument("--version", action="version", version=f"idh {__version__}")
    parser.add_argument(
        "--no-auto-update",
        action="store_true",
        help="disable auto-update for this run",
    )
    parser.add_argument(
        "--force-update",
        action="store_true",
        help="force an auto-update check for this run",
    )
    subparsers = parser.add_subparsers(dest="command")

    connect = subparsers.add_parser("connect", help="save and connect a device address")
    connect.add_argument("endpoint", nargs="?", help="device address (192.168.100.65:8088), usb, or usb:<udid>")
    connect.add_argument("--timeout", type=float, default=PROBE_TIMEOUT, help="HTTP probe timeout in seconds")
    connect.add_argument("--force", action="store_true", help="save the address even when the device is unreachable")
    connect.add_argument("--json", action="store_true", help="output JSON")

    disconnect = subparsers.add_parser("disconnect", help="remove a saved device address")
    disconnect.add_argument("endpoint", nargs="?", help="device address to remove")
    disconnect.add_argument("--all", action="store_true", help="remove all saved addresses")

    devices = subparsers.add_parser("devices", help="list saved devices and --endpoint targets")
    devices.add_argument("--json", action="store_true", help="output JSON")
    _add_endpoint_options(devices)

    reconnect = subparsers.add_parser("reconnect", help="re-probe a saved device and reconnect it")
    reconnect.add_argument("target", nargs="?", help="address or connection id; omit for the selected/only saved device")
    reconnect.add_argument("--timeout", type=float, default=5.0, help="HTTP probe timeout in seconds")
    reconnect.add_argument("--json", action="store_true", help="output JSON")

    inventory_parser = subparsers.add_parser("status", help="read-only connection and live App facts for desktop Agents")
    inventory_parser.add_argument("--json", action="store_true")
    inventory_parser.add_argument("--timeout", type=float, default=PROBE_TIMEOUT)
    _add_endpoint_options(inventory_parser)

    tools = subparsers.add_parser("tools", help="discover actual device capabilities or independent TrollStore tools")
    tools.add_argument("--target", help="current target_id returned by status or devices")
    tools.add_argument("--json", action="store_true")
    _add_endpoint_options(tools)

    mcp = subparsers.add_parser("mcp", help="provide CLI-owned MCP over IDH application services")
    mcp.add_argument("--target", help="select a device connection or independent TrollStore app")
    mcp.add_argument("--device-session", action="store_true", help="use exactly one explicit device API endpoint")
    _add_endpoint_options(mcp)

    call = subparsers.add_parser("call", help="execute a domain operation on the selected device")
    call.add_argument("target", nargs="?", help="address, connection id, or app bundle; omit with one online connection")
    call.add_argument("tool_name", nargs="?", help="domain operation name (TrollStore: its MCP tool name)")
    call.add_argument("--arguments", default="{}", metavar="JSON", help="operation arguments as a JSON object")
    call.add_argument("--allow-mutation", action="store_true", help="allow tools that mutate remote state")
    call.add_argument("--json", action="store_true", help="output the domain result (or independent TrollStore MCP result)")
    call.add_argument("--bundle-id", help="select an application on the device")
    call.add_argument("--process-generation", help="exact observed process generation")
    _add_endpoint_options(call)

    export = subparsers.add_parser("export", help="export retained events to a local JSON file")
    export.add_argument("target", nargs="?", help="target_id from `idh devices`; omit with a single online device")
    export.add_argument("--bundle-id", help="App bundle for stored device archives; no live Agent is required")
    export.add_argument("--output", "-o", metavar="PATH", help="output path (default: timestamped file in the current directory)")
    export.add_argument("--force", action="store_true", help="replace an existing output file")
    export.add_argument(
        "--category",
        choices=("all", "digest", "hmac", "sym", "asym", "file", "sys", "net", "keychain", "other"),
        default="all",
        help="event category (default: all)",
    )
    export.add_argument("--query", default="", help="keyword filter")
    export.add_argument("--after-seq", type=int, default=0, help="export events after this seq")
    export.add_argument("--until-seq", type=int, help="inclusive upper seq bound")
    export.add_argument("--since-ts-ms", type=int, help="minimum event timestamp in epoch milliseconds")
    export.add_argument("--until-ts-ms", type=int, help="maximum event timestamp in epoch milliseconds")
    export.add_argument("--page-size", type=int, default=10, help="TrollStore page size (1-100); stored device archive traversal uses bounded native pages")
    export.add_argument(
        "--max-blob-bytes",
        type=int,
        default=64 * 1024,
        help="TrollStore process-export field budget; stored device archives preserve recorded fields",
    )
    export.add_argument("--include-dumps", action="store_true", help="include hexdumps in addition to hex")
    _add_endpoint_options(export)

    panel = subparsers.add_parser("panel", help="serve the device page on this computer")
    panel.add_argument("--bind", default="127.0.0.1:8766", help="local address for the page")
    _add_endpoint_options(panel)

    update = subparsers.add_parser("update", help="check for and upgrade idh to the latest version")
    update.add_argument("--check-only", action="store_true", help="only check the latest PyPI version, do not upgrade")
    update.add_argument("--yes", "-y", action="store_true", help="upgrade without confirmation")

    settings = subparsers.add_parser("settings", help="view or change idh settings")
    settings.add_argument("--json", action="store_true", help="output settings as JSON")
    settings.add_argument("--auto-update", choices=("on", "off"), help="enable/disable automatic idh updates")
    settings.add_argument("--update-interval", type=float, metavar="SECONDS", help="seconds between auto-update checks")
    settings.add_argument("--prompt-interval", type=float, metavar="SECONDS", help="seconds between prompt/skill refreshes")
    settings.add_argument("--prompt-registry", metavar="URL", help="prompt/skill registry index URL")
    return parser


def _normalize_argv(argv: Sequence[str]) -> list[str]:
    values = list(argv)
    if values and values[0] == "--devices":
        return ["devices", *values[1:]]
    return values


def _print_inventory(data: dict[str, object]) -> None:
    devices = data.get("devices", [])
    if not devices:
        print("no saved or specified IOSDecryptHub devices")
        print("run: idh connect <device IP>:8088")
        return
    online_count = 0
    total = 0
    for device in devices:
        print(f"{device['name']}")
        for app in device["apps"]:
            total += 1
            status = app["properties"].get("status", "unknown")
            online = status == "online"
            online_count += 1 if online else 0
            flag = "✓" if online else "✗"
            print(f"  [{app['index']}] {flag} {app['app']}  {app['device']}:{app['port']}")
            print(f"      target: {app['id']}")
            print(f"      MCP: {app['mcp']}")
    print(f"\n{online_count}/{total} online")


def _run_connect(args: argparse.Namespace) -> int:
    if not args.endpoint:
        endpoints = load_saved_endpoints()
        data = inventory(endpoints)
        if args.json:
            print(json.dumps(data, ensure_ascii=False, indent=2))
        else:
            print(f"config: {config_path()}")
            _print_inventory(data)
        return 0
    try:
        if args.endpoint == "usb" or args.endpoint.startswith("usb:"):
            endpoint = _pick_usb_endpoint(args.endpoint[4:] or None)
        else:
            endpoint = AppEndpoint.from_url(args.endpoint)
    except ValueError as exc:
        print(f"idh: {exc}", file=sys.stderr)
        return 2
    probed = probe_endpoint(resolve_endpoint(endpoint), timeout=max(0.1, args.timeout))
    online = probed.properties.get("status") == "online"
    if not online and not args.force:
        print(
            f"idh: cannot reach {endpoint.base_url}; make sure the target app is running, or use --force to save",
            file=sys.stderr,
        )
        return 1
    if probed.kind not in {"app", "device"}:
        for saved in load_saved_endpoints():
            if saved.connection_id.casefold() == endpoint.connection_id.casefold() and saved.kind:
                probed = probed.with_kind(saved.kind)
                break
    added = save_endpoint(probed)
    result = {
        "saved": True,
        "added": added,
        "config": str(config_path()),
        "endpoint": probed.as_dict(),
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        state = "connected and saved" if online else "device unreachable, saved anyway"
        duplicate = " (already exists)" if not added else ""
        print(f"{state}{duplicate}: {endpoint.base_url}")
        if online and probed.kind == "device":
            print(f"  Device: idhjd  apps {probed.properties.get('app_count', '0')}")
            print(f"  MCP: {probed.connection_id}")
        elif online:
            print(f"  App: {probed.app_name}  {probed.bundle_id or '-'}")
            print(f"  MCP: {probed.connection_id}")
    return 0


def _run_disconnect(args: argparse.Namespace) -> int:
    if args.all:
        count = clear_endpoints()
        print(f"removed {count} saved connection(s)")
        return 0
    if not args.endpoint:
        print("idh: disconnect needs an address, or use --all", file=sys.stderr)
        return 2
    try:
        removed = remove_endpoint(args.endpoint)
    except ValueError as exc:
        print(f"idh: {exc}", file=sys.stderr)
        return 2
    if not removed:
        print(f"idh: no saved connection found: {args.endpoint}", file=sys.stderr)
        return 1
    # 删掉的正是当前选中：指针交给剩下的第一台设备，否则 `idh reconnect` 无参数时会指向已删除的地址
    selected = load_selected()
    if selected and selected.casefold() == AppEndpoint.from_url(args.endpoint).connection_id.casefold():
        remaining = next(iter(_saved_devices()), None)
        save_selected(remaining.connection_id if remaining else "")
    print(f"removed: {AppEndpoint.from_url(args.endpoint).base_url}")
    return 0


def _usb_available(endpoints: Sequence[AppEndpoint]) -> list[dict]:
    saved = {endpoint.properties.get("usb_udid") for endpoint in endpoints}
    try:
        devices = usbmux_devices(timeout=1.0)
    except UsbMuxError:
        return []
    return [device for device in devices if device["udid"] not in saved]


def _run_reconnect(args: argparse.Namespace) -> int:
    entry = _resolve_saved_device(args.target, command="reconnect")
    probed = _reconnect_endpoint(entry, timeout=max(0.1, args.timeout))
    online = probed.properties.get("status") == "online"
    app_count = probed.properties.get("app_count")
    result = {
        "ok": online,
        "online": online,
        "id": probed.connection_id,
        "address": probed.base_url,
        "kind": probed.kind,
        "apps": int(app_count) if isinstance(app_count, str) and app_count.isdigit() else None,
        "moved_from": entry.connection_id if entry.connection_id != probed.connection_id else None,
        # 连接层失败时 probe 不带 error 字段（只有 invalid_stats 那类才带），这里给个确切原因
        "error": probed.properties.get("error") or (None if online else "unreachable"),
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif online:
        apps = f"  apps {result['apps']}" if result["apps"] is not None else ""
        moved = f" (moved from {result['moved_from']})" if result["moved_from"] else ""
        print(f"reconnected: {probed.base_url}{moved}{apps}")
        print(f"  MCP: {probed.connection_id}")
    else:
        reason = result["error"] or "unreachable"
        print(f"idh: device still unreachable: {entry.base_url} ({reason})", file=sys.stderr)
    return 0 if online else 1


def _run_devices(args: argparse.Namespace) -> int:
    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    data = inventory(endpoints)
    available = _usb_available(endpoints)
    if args.json:
        if available:
            data["usb_available"] = available
        print(json.dumps(data, ensure_ascii=False, indent=2))
    else:
        _print_inventory(data)
        for device in available:
            print(f"  [usb] {device['udid']}  (connect: idh connect usb:{device['udid']})")
    return 0


def _run_status(args: argparse.Namespace) -> int:
    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    print(json.dumps(status(endpoints, timeout=args.timeout), ensure_ascii=False, indent=2))
    return 0


def _run_tools(args: argparse.Namespace) -> int:
    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    try:
        endpoint = _resolve_device(endpoints, args.target, command="tools")
        if endpoint.kind == "device":
            result = ApplicationService(_device_client(endpoint)).discover()
        else:
            # Independent TrollStore product transport, not a jailbreak fallback.
            client = MCPHTTPClient(endpoint, timeout=10.0)
            client.ensure_initialized()
            response = client.send({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
            result = response.get("result") if isinstance(response, dict) and "error" not in response else None
            if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
                raise UsageError("invalid tools/list response")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except UsageError as error:
        print(str(error), file=sys.stderr)
        return 2
    except (SystemExit, MCPTransportError, DeviceError) as error:
        print(f"idh: {error}", file=sys.stderr)
        return 1


def _run_mcp(args: argparse.Namespace) -> int:
    if args.device_session:
        return _run_device_session_mcp(args)
    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    if not endpoints:
        print(
            "idh: no devices; run idh connect <device IP>:8088 or pass --endpoint",
            file=sys.stderr,
        )
        return 2
    try:
        if args.target:
            endpoint = _resolve_device(endpoints, args.target, command="mcp")
        else:
            checked = _probed_endpoints(endpoints)
            online = [item for item in checked if item.properties.get("status") == "online"]
            if len(online) == 1:
                endpoint = online[0]
            elif not online and len(checked) == 1 and checked[0].kind == "device":
                # A known device may reconnect later. The CLI's fixed MCP interface
                # is independent of daemon liveness and must not become an app proxy.
                endpoint = checked[0]
            elif any(item.kind == "device" for item in checked):
                print(
                    "idh: more than one connection is online; pass an address or connection id",
                    file=sys.stderr,
                )
                return 2
            else:
                handler = GatewayServer(lambda: endpoints).handle
                serve_stdio(handler)
                return 0
    except (SystemExit, UsageError) as exc:
        print(str(exc), file=sys.stderr)
        return 2 if isinstance(exc, UsageError) else 1
    if endpoint.kind == "device":
        return _serve_device_session(endpoint)
    print(f"idh: proxying to {endpoint.base_url} ({endpoint.app_name})", file=sys.stderr)
    serve_stdio(TransparentProxy(lambda: endpoints, endpoint.key).handle)
    return 0


def _run_device_session_mcp(args: argparse.Namespace) -> int:
    if args.target or len(args.endpoint) != 1:
        print("idh: --device-session requires exactly one --endpoint and no --target", file=sys.stderr)
        return 2
    try:
        endpoint = AppEndpoint.from_url(args.endpoint[0])
    except ValueError:
        print("idh: invalid device-session endpoint", file=sys.stderr)
        return 2
    return _serve_device_session(endpoint)


def _run_call(args: argparse.Namespace) -> int:
    try:
        tool_arguments = json.loads(args.arguments)
    except json.JSONDecodeError as exc:
        print(f"idh: --arguments is not valid JSON: {exc}", file=sys.stderr)
        return 2
    if not isinstance(tool_arguments, dict):
        print("idh: --arguments must be a JSON object", file=sys.stderr)
        return 2
    if args.tool_name is None and args.target:
        args.tool_name = args.target
        args.target = None
    if not args.tool_name:
        print("idh: call needs a tool name", file=sys.stderr)
        return 2

    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    try:
        endpoint = _resolve_device(endpoints, args.target, command="call")
    except SystemExit as exc:
        print(str(exc), file=sys.stderr)
        return 1
    if is_mutating_tool(args.tool_name) and not args.allow_mutation:
        print(
            f"idh: tool {args.tool_name} mutates remote state; pass --allow-mutation to confirm",
            file=sys.stderr,
        )
        return 2
    if endpoint.kind == "device":
        try:
            if args.bundle_id:
                tool_arguments["bundleId"] = args.bundle_id
            if args.process_generation:
                tool_arguments["processGeneration"] = args.process_generation
            result = ApplicationService(_device_client(endpoint)).execute(
                args.tool_name, tool_arguments, allow_mutation=args.allow_mutation,
                resolve_unique_process=True)
        except DeviceError as error:
            value = {"ok": False, "error": {"code": error.code, "message": error.message,
                     **({"details": error.details} if error.details is not None else {})}}
            if args.json:
                print(json.dumps(value, ensure_ascii=False, indent=2))
            else:
                print(f"idh: {error.code}: {error.message}", file=sys.stderr)
            return 2 if error.code == "mutation_confirmation_required" else 1
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    try:
        client = MCPHTTPClient(endpoint)
        client.ensure_initialized()
        response = client.send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": args.tool_name, "arguments": tool_arguments},
            }
        )
    except UsageError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except MCPTransportError as exc:
        print(f"idh: {exc}", file=sys.stderr)
        return 1
    if isinstance(response, dict) and "error" in response:
        print(f"idh: remote MCP error: {json.dumps(response['error'], ensure_ascii=False)}", file=sys.stderr)
        return 1
    result = response.get("result", {}) if isinstance(response, dict) else {}
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        content = result.get("content", []) if isinstance(result, dict) else []
        texts = [item.get("text") for item in content if isinstance(item, dict) and item.get("text")]
        if texts:
            print("\n".join(texts))
        else:
            print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if isinstance(result, dict) and result.get("isError") else 0


def _export_page(client: MCPHTTPClient, arguments: dict[str, object], request_id: int) -> dict[str, object]:
    response = client.send(
        {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": "tools/call",
            "params": {"name": "export_events", "arguments": arguments},
        }
    )
    if not isinstance(response, dict):
        raise TypeError("remote export_events returned no valid response")
    if "error" in response:
        raise ValueError(f"remote MCP error: {json.dumps(response['error'], ensure_ascii=False)}")
    result = response.get("result")
    if not isinstance(result, dict):
        raise TypeError("remote export_events response is missing result")
    if result.get("isError"):
        content = result.get("content")
        if isinstance(content, list):
            messages = [
                item.get("text")
                for item in content
                if isinstance(item, dict) and isinstance(item.get("text"), str)
            ]
            if messages:
                raise ValueError("; ".join(messages))
        raise ValueError("remote export_events failed")
    structured = result.get("structuredContent")
    if not isinstance(structured, dict):
        raise TypeError("remote export_events returned no structuredContent; update IOSDecryptHub")
    if not isinstance(structured.get("events"), list) or not isinstance(structured.get("cursor"), dict):
        raise TypeError("remote export_events returned an invalid page")
    return structured


def _safe_filename_part(value: str) -> str:
    cleaned = "".join(char if char.isalnum() or char in ".-_" else "_" for char in value)
    return cleaned.strip("._") or "app"


def _run_export(args: argparse.Namespace) -> int:
    if args.after_seq < 0 or (args.until_seq is not None and args.until_seq < 0):
        print("idh: --after-seq and --until-seq must be >= 0", file=sys.stderr)
        return 2
    if not 1 <= args.page_size <= 100:
        print("idh: --page-size must be between 1 and 100", file=sys.stderr)
        return 2
    if not 0 <= args.max_blob_bytes <= 1024 * 1024:
        print("idh: --max-blob-bytes must be between 0 and 1048576", file=sys.stderr)
        return 2

    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    try:
        endpoint = _resolve_device(endpoints, args.target, command="export")
    except SystemExit as exc:
        print(str(exc), file=sys.stderr)
        return 1
    if endpoint.kind == "device":
        try:
            app = ApplicationService(_device_client(endpoint))
            bundle = args.bundle_id or app.select_process().bundle_id
            if args.max_blob_bytes != 64 * 1024 or args.include_dumps:
                raise DeviceError("process_export_option", "Stored archives preserve recorded fields. Use call export_events for process-specific blob/dump options", status=400)
            categories = None if args.category == "all" else [["digest", "hmac", "sym", "asym", "file", "sys", "net", "keychain", "other"].index(args.category)]
            result = export_archive_file(app, bundle, output=args.output, categories=categories,
                force=args.force, query=args.query, after_seq=args.after_seq, until_seq=args.until_seq,
                since_ts_ms=args.since_ts_ms, until_ts_ms=args.until_ts_ms)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        except DeviceError as error:
            print(f"idh: {error.code}: {error.message}", file=sys.stderr)
            return 1

    if args.output:
        output = Path(args.output).expanduser().resolve()
    else:
        identity = endpoint.bundle_id or endpoint.app_name
        stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
        output = (Path.cwd() / f"idh-events-{_safe_filename_part(identity)}-{stamp}.json").resolve()
    if output.exists() and not args.force:
        print(f"idh: output already exists: {output} (use --force to replace)", file=sys.stderr)
        return 2

    arguments: dict[str, object] = {
        "category": args.category,
        "after_seq": args.after_seq,
        "limit": args.page_size,
        "max_blob_bytes": args.max_blob_bytes,
        "include_dumps": args.include_dumps,
    }
    if args.query:
        arguments["query"] = args.query
    if args.until_seq is not None:
        arguments["until_seq"] = args.until_seq
    if args.since_ts_ms is not None:
        arguments["since_ts_ms"] = args.since_ts_ms
    if args.until_ts_ms is not None:
        arguments["until_ts_ms"] = args.until_ts_ms

    temp_path: Path | None = None
    try:
        client = MCPHTTPClient(endpoint, timeout=30.0)
        client.ensure_initialized()
        page = _export_page(client, arguments, 1)
        cursor = page["cursor"]
        snapshot_until = cursor.get("snapshot_until_seq")
        if not isinstance(snapshot_until, int):
            raise TypeError("remote export_events cursor is missing snapshot_until_seq")
        arguments["until_seq"] = snapshot_until

        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=output.parent,
            prefix=f".{output.name}.",
            suffix=".tmp",
            delete=False,
        ) as temp:
            temp_path = Path(temp.name)
            metadata = {
                "format": "iosdecrypthub.export.v1",
                "exported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "source": endpoint.as_dict(),
                "server_version": page.get("server_version"),
                "process": page.get("process", {}),
                "start_after_seq": args.after_seq,
                "snapshot_until_seq": snapshot_until,
                "filters": {
                    key: value
                    for key, value in arguments.items()
                    if key not in {"after_seq", "until_seq", "limit"}
                },
                "retention_note": page.get("retention_note"),
                "sensitive_data_warning": page.get("sensitive_data_warning"),
            }
            prefix = json.dumps(metadata, ensure_ascii=False, indent=2).rstrip()
            temp.write(prefix[:-1])
            temp.write(',\n  "events": [\n')

            count = 0
            first_event = True
            request_id = 2
            previous_after = args.after_seq
            while True:
                events = page["events"]
                for event in events:
                    if not isinstance(event, dict):
                        raise TypeError("remote export_events page contains a non-object event")
                    if not first_event:
                        temp.write(",\n")
                    temp.write("    ")
                    temp.write(json.dumps(event, ensure_ascii=False, separators=(",", ":")))
                    first_event = False
                    count += 1

                cursor = page["cursor"]
                if not cursor.get("has_more"):
                    break
                next_after = cursor.get("next_after_seq")
                if not isinstance(next_after, int) or next_after <= previous_after:
                    raise ValueError("remote export_events cursor did not advance")
                if cursor.get("snapshot_until_seq") != snapshot_until:
                    raise ValueError("remote export_events changed snapshot_until_seq during paging")
                previous_after = next_after
                arguments["after_seq"] = next_after
                page = _export_page(client, arguments, request_id)
                request_id += 1

            temp.write(f'\n  ],\n  "count": {count}\n}}\n')
            temp.flush()
            os.fsync(temp.fileno())
        if output.exists() and not args.force:
            raise FileExistsError(f"output appeared during export: {output} (use --force to replace)")
        os.replace(temp_path, output)
    except (MCPTransportError, OSError, TypeError, ValueError) as exc:
        if temp_path is not None:
            try:
                temp_path.unlink(missing_ok=True)
            except OSError:
                pass
        print(f"idh: export failed: {exc}", file=sys.stderr)
        return 1

    print(f"exported {count} event(s) from {endpoint.app_name} to {output}")
    print("warning: the file may contain keys, plaintext, ciphertext, tokens, and request data", file=sys.stderr)
    return 0


def _run_update(args: argparse.Namespace) -> int:
    info = check_for_update()
    current = info["current"]
    latest = info["latest"]
    if not latest:
        print("idh: cannot check the latest PyPI version (network unreachable)", file=sys.stderr)
        return 1
    if not info["update_available"]:
        print(f"idh is already up to date ({current})")
        return 0
    print(f"new version available: {current} -> {latest}")
    method = detect_install_method()
    print(f"install method: {method}")
    if args.check_only:
        return 0
    if not args.yes:
        try:
            confirm = input("upgrade now? [y/N] ")
        except EOFError:
            confirm = ""
        if confirm.strip().lower() != "y":
            print("cancelled")
            return 0
    print(f"upgrading idh -> {latest} ...")
    ok, output = run_upgrade(method, capture=True)
    if output:
        print(output)
    if not ok:
        print(f"idh: upgrade failed: {output}", file=sys.stderr)
        print(f"idh: run manually: {method} upgrade", file=sys.stderr)
        return 1
    print(f"upgrade complete, current version: {latest}")
    return 0


def _run_settings(args: argparse.Namespace) -> int:
    changes: dict[str, object] = {}
    if args.auto_update:
        changes["auto_update"] = args.auto_update == "on"
    if args.update_interval is not None:
        changes["update_interval"] = max(0.0, args.update_interval)
    if args.prompt_interval is not None:
        changes["prompt_interval"] = max(0.0, args.prompt_interval)
    if args.prompt_registry:
        changes["prompt_registry"] = args.prompt_registry.strip()
    settings = update_settings(**changes) if changes else load_settings()
    if args.json:
        print(json.dumps(settings, ensure_ascii=False, indent=2))
    else:
        print(f"auto_update: {str(settings['auto_update']).lower()}")
        print(f"update_interval: {int(settings['update_interval'])}")
        print(f"last_update_check: {settings['last_update_check']}")
        print(f"last_update_version: {settings['last_update_version']}")
        print(f"prompt_registry: {settings['prompt_registry']}")
        print(f"prompt_interval: {int(settings['prompt_interval'])}")
        print(f"last_prompt_check: {settings['last_prompt_check']}")
    return 0


def _run_auto_update(args: argparse.Namespace) -> None:
    if getattr(args, "no_auto_update", False):
        return
    force = bool(getattr(args, "force_update", False))
    with contextlib.suppress(Exception):
        maybe_update_prompts(force=force, timeout=3.0)
    if args.command == "mcp":
        thread = threading.Thread(
            target=maybe_auto_update,
            kwargs={"force": force, "allow_upgrade": True},
            daemon=True,
        )
        thread.start()
        return
    with contextlib.suppress(Exception):
        maybe_auto_update(force=force, allow_upgrade=True)


_PANEL_SESSION_ROUTE = re.compile(r"/api/sessions(?:/[A-Za-z0-9_-]{1,64}(?:/events)?)?")
_PANEL_APP_EXPORT_ROUTE = re.compile(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/export")
_PANEL_APP_EVENTS_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/events")
_PANEL_APP_ICON_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/icon")
_PANEL_APP_SETTINGS_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/settings")
_PANEL_TOOL_PATH = r"(?:files|files/preview|files/download|symbols|symbols/images|dump/images|dump/status|dump/download|dump/image)"
_PANEL_APP_TOOLS_ROUTE = re.compile(
    rf"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{{0,254}}/tools/{_PANEL_TOOL_PATH}"
)
_PANEL_APP_ADVANCED_ROUTE = re.compile(
    r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/advanced/(process|diagnostics|settings|webkit-probe)"
)
_PANEL_APP_WEBKIT_ROUTE = re.compile(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/advanced/webkit-probe")
_PANEL_APP_DUMP_READ_ROUTE = re.compile(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/tools/dump/(images|status|download|image)")
_PANEL_APP_DUMP_ROUTE = re.compile(r"/api/apps/[A-Za-z0-9][A-Za-z0-9._-]{0,254}/tools/dump")
_PANEL_SETTINGS_ROUTE = "/api/session-settings"
_PANEL_SETTINGS_MAX_BYTES = 4096
# Complete document<=24KiB, plus device/revision/process-generation envelope.
_PANEL_APP_SETTINGS_MAX_BYTES = 32 * 1024
# 设备侧注入接口（GET 读 / POST 写）与本机设备注册表
_PANEL_DEVICE_READ = {"/api/apps", "/api/injection-scope", "/api/device-profile"}
_PANEL_DEVICE_WRITE = {"/api/injection-scope", "/api/apps/relaunch", "/api/apps/stop", "/api/apps/clear"}
_PANEL_DEVICES_ROUTE = "/api/devices"
_BUNDLE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}")
# 设备应答上限。文件预览的 hexdump 也走这条 JSON 通道（64KB 文件的 dump 约 260KB），
# 原来按 65537 字节读会被截断，json.loads 直接失败，表现为预览 502 空响应。
_PANEL_JSON_MAX_BYTES = 16 * 1024 * 1024
_PANEL_JSON_TIMEOUT_SECONDS = 10.0


class PanelPayloadTooLarge(Exception):
    """设备应答超过面板代理上限（不是设备掉线，不能报成 device_unavailable）。"""


def _panel_request(endpoint: AppEndpoint, path: str, *, body: bytes | None = None) -> tuple[int, object]:
    # /api/device is the transport primitive used by the shared facade, never MCP.
    if urlsplit(path).path in {"/health", "/api/device"}:
        return _raw_panel_request(endpoint, path, body=body)
    return ApplicationService(DeviceClient(endpoint, requester=_raw_panel_request)).request_json(path, body=body)


def _raw_panel_request(
    endpoint: AppEndpoint, path: str, *, body: bytes | None = None
) -> tuple[int, object]:
    endpoint = resolve_endpoint(endpoint)
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    is_rpc = urlsplit(path).path == "/api/device"
    timeout = DEVICE_RPC_TIMEOUT_SECONDS if is_rpc else _PANEL_JSON_TIMEOUT_SECONDS
    try:
        with contextlib.closing(HTTPConnection(endpoint.primary_address, endpoint.port, timeout=timeout)) as connection:
            connection.request("GET" if body is None else "POST", path, body=body, headers=headers)
            response = connection.getresponse()
            response_limit = 4 * 1024 * 1024 if is_rpc else _PANEL_JSON_MAX_BYTES
            payload = response.read(response_limit + 1)
            if len(payload) > response_limit:
                print(f"idh: device response too large (>{response_limit} bytes): {path}", file=sys.stderr)
                raise PanelPayloadTooLarge(path)
            return response.status, read_json_bytes(payload) if payload else None
    except TimeoutError as error:
        if is_rpc:
            raise DeviceError("device_timeout", "Device capability request timed out; completion is unconfirmed", {
                "phase": "rpc", "timeoutSeconds": timeout, "operationMayContinue": True}, status=504) from error
        raise



def _panel_blob(endpoint: AppEndpoint, path: str, *, accept: str = "image/png") -> tuple[int, bytes, str]:
    endpoint = resolve_endpoint(endpoint)
    with contextlib.closing(HTTPConnection(endpoint.primary_address, endpoint.port, timeout=30)) as connection:
        connection.request("GET", path, headers={"Accept": accept})
        response = connection.getresponse()
        return response.status, response.read(), response.headers.get_content_type()


def _run_panel(args: argparse.Namespace) -> int:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    # manual_endpoints 只放命令行显式给的，device_pool 用它区分「本次指定」和「从配置读到的」：
    # 后者必须每次重读文件，否则面板删掉设备后列表要等重启才消失。
    manual_endpoints = _manual_endpoints(args.endpoint, include_saved=False)
    endpoints = _manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    try:
        endpoint = _resolve_device(endpoints, None, command="panel")
    except SystemExit:
        # 多设备在线不报错退出：取第一台在线设备，页面里可切换
        endpoint = next(
            (e for e in _probed_endpoints(endpoints)
             if e.kind == "device" and e.properties.get("status") == "online"),
            None,
        )  # 零设备时为 None：面板照常起，由页面里的设备入口添加
    if args.endpoint and endpoint is None:
        # 显式点名了目标却一台都没解析出来：别让人对着空面板猜（沿用已保存选择时才进恢复模式）
        print(f"idh: no reachable device for --endpoint {' '.join(args.endpoint)}", file=sys.stderr)
        return 2
    if endpoint is not None and endpoint.kind != "device":
        print("idh: panel serves a device connection", file=sys.stderr)
        return 2
    host, _, port_text = args.bind.rpartition(":")
    host = host or "127.0.0.1"
    try:
        port = int(port_text)
        if host not in {"127.0.0.1", "localhost"} or not 0 <= port <= 65535:
            raise ValueError
    except ValueError:
        print("idh: --bind must use 127.0.0.1 or localhost and a valid port", file=sys.stderr)
        return 2
    saved_selected = load_selected() if not args.no_saved and not args.endpoint else ""
    if saved_selected:
        for saved in load_saved_endpoints():
            if saved.connection_id.casefold() == saved_selected.casefold() and saved.kind == "device":
                endpoint = saved
                break
    current = {"endpoint": endpoint}
    registry_lock = threading.RLock()

    def device_pool() -> list[AppEndpoint]:
        merged = {e.connection_id.casefold(): e for e in manual_endpoints}
        if not args.no_saved:
            for entry in load_saved_endpoints():
                # kind 只有探活确认是 idhjd 之后才会变成 device；离线添加的设备 kind 为空，
                # 也必须留在列表里，否则「添加 → 离线 → 消失 → 无法重连」。
                if entry.kind != "app":
                    merged[entry.connection_id.casefold()] = entry
        return list(merged.values())

    def device_records() -> dict:
        saved = device_pool()
        probed = [item for item in _probed_endpoints(saved, timeout=3.0) if item.kind != "app"]
        selected = current["endpoint"].connection_id if current["endpoint"] else ""
        return {
            "devices": [panel_device_record(item, selected) for item in probed],
            "usb": [device["udid"] for device in _usb_available(saved)],
            "selected": selected,
        }

    try:
        if current["endpoint"] is not None:
            code, health = _panel_request(current["endpoint"], "/health")
            if code != 200 or not isinstance(health, dict) or health.get("service") != "idhjd":
                raise UsageError("idh: panel serves a device connection")
    except UsageError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except (HTTPException, OSError, ValueError, PanelPayloadTooLarge) as exc:
        if args.endpoint:
            # 显式 --endpoint 指定了目标却连不上：按原来的语义直接失败，别让人对着空面板猜
            print(str(exc), file=sys.stderr)
            return 2
        # 沿用的是已保存的当前设备：离线不能拦启动，设备菜单正是用来把它重连回来的。
        print(f"idh: selected device unreachable at startup ({exc}); starting in recovery mode",
              file=sys.stderr)
    try:
        panel_files = files("idh")
        page = panel_files.joinpath("panel.html").read_bytes()
        assets = {
            "/wechat-follow.png": (panel_files.joinpath("wechat-follow.png").read_bytes(), "image/png"),
        }
    except (HTTPException, OSError, ValueError, UsageError, DeviceError) as exc:
        print(str(exc), file=sys.stderr)
        return 2

    class Handler(BaseHTTPRequestHandler):
        timeout = 5

        def valid_host(self) -> bool:
            allowed_hosts = {
                f"127.0.0.1:{self.server.server_port}",
                f"localhost:{self.server.server_port}",
            }
            if self.server.server_port == 80:
                allowed_hosts.update(("127.0.0.1", "localhost"))
            hosts = self.headers.get_all("Host") or []
            return len(hosts) == 1 and hosts[0] in allowed_hosts

        def write_body(self, code: int, body: bytes, kind: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def write_json(self, code: int, data: object) -> None:
            self.write_body(code, json.dumps(data).encode(), "application/json")

        def bind_request_device(self) -> bool:
            """Pin this entire request to a registered device; never follow a later global select."""
            self.request_health = None
            try:
                target = urlsplit(self.path)
                if target.scheme or target.netloc or target.fragment:
                    raise ValueError("invalid request target")
                pairs = parse_qsl(target.query, keep_blank_values=True)
            except ValueError:
                self.write_json(400, {"error": "invalid_device_identity"})
                return False
            query_ids = [v for k, v in pairs if k == "__idhDevice"]
            headers = self.headers.get_all("X-IDH-Device") or []
            if len(query_ids) > 1 or len(headers) > 1 or any(not v for v in query_ids + headers):
                self.write_json(400, {"error": "invalid_device_identity"})
                return False
            if headers and query_ids and headers[0].casefold() != query_ids[0].casefold():
                self.write_json(409, {"error": "device_identity_mismatch"})
                return False
            wanted = (headers or query_ids or [""])[0]
            endpoint = current["endpoint"]
            if wanted:
                endpoint = next((e for e in device_pool()
                                 if e.connection_id.casefold() == wanted.casefold()), None)
                if endpoint is None:
                    self.write_json(409, {"error": "unknown_device"})
                    return False
            if endpoint is not None and target.path not in {"/health", "/api/devices"}:
                # Registry entries carry addresses, not trusted version receipts. Revalidate
                # this pinned device, including after a daemon replacement on the same port.
                try:
                    code, health = _panel_request(endpoint, "/health")
                except (HTTPException, OSError, ValueError, UsageError, PanelPayloadTooLarge, DeviceError):
                    self.write_json(502, {"error": "device_unavailable"})
                    return False
                if code != 200 or not isinstance(health, dict) or health.get("service") != "idhjd":
                    self.write_json(502, {"error": "device_unavailable"})
                    return False
                if not device_contract_matches(health.get("productContract")):
                    self.write_json(409, {"error": "contract_mismatch", "requiredVersion": DEVICE_PRODUCT_CONTRACT["productVersion"]})
                    return False
                self.request_health = health
            self.request_endpoint = endpoint
            if query_ids:
                # Local transport metadata must never reach the device/tool endpoint.
                query = urlencode([(k, v) for k, v in pairs if k != "__idhDevice"])
                self.path = target.path + ("?" + query if query else "")
            return True

        def relay_settings(self, body: bytes | None = None) -> None:
            endpoint = self.request_endpoint
            if not endpoint:
                self.write_json(502, {"error": "device_unavailable"})
                return
            try:
                code, data = _panel_request(endpoint, _PANEL_SETTINGS_ROUTE, body=body)
            except (HTTPException, OSError, ValueError, UsageError, PanelPayloadTooLarge, DeviceError):
                self.write_json(502, {"error": "device_unavailable"})
                return
            if code not in {200, 400, 401, 403, 404, 409, 500, 504}:
                self.write_json(502, {"error": "device_unavailable"})
                return
            self.write_json(code, data if isinstance(data, dict) else {"error": "settings_unavailable"})

        def relay_app_settings(self, path: str, expected_device: object, body: bytes | None = None) -> None:
            # Capture the endpoint once: another browser may change the shared selection meanwhile.
            endpoint = self.request_endpoint
            if not endpoint:
                self.write_json(502, {"error": "device_unavailable"})
                return
            if not isinstance(expected_device, str) or not expected_device:
                self.write_json(400, {"error": "device_identity_required"})
                return
            if endpoint.connection_id.casefold() != expected_device.casefold():
                self.write_json(409, {"error": "device_changed"})
                return
            try:
                code, data = _panel_request(endpoint, path, body=body)
            except (HTTPException, OSError, ValueError, UsageError, PanelPayloadTooLarge, DeviceError):
                self.write_json(502, {"error": "device_unavailable"})
                return
            if code not in {200, 400, 401, 403, 404, 409, 413, 500, 503, 504}:
                code, data = 502, {"error": "app_settings_unavailable"}
            self.write_json(code, data if isinstance(data, dict) else {"error": "app_settings_unavailable"})

        def relay_dump(self, bundle: str, *, body: bytes | None = None, binary: bool = False) -> None:
            endpoint = self.request_endpoint
            if endpoint is None:
                self.write_json(502, {"ok": False, "error": "device_unavailable"})
                return
            query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
            generations = query.get("processGeneration", [])
            if len(generations) != 1 or not valid_generation(generations[0]):
                self.write_json(409, {"ok": False, "error": "process_generation_required"})
                return
            generation = generations[0]
            # The same request's bound health snapshot is an independent authority
            # for expected PID. Request metadata alone is never a source receipt.
            health = self.request_health
            apps = health.get("apps") if isinstance(health, dict) else None
            matches = [item for item in apps if isinstance(item, dict) and item.get("bundleId") == bundle
                       and item.get("processGeneration") == generation] if isinstance(apps, list) else []
            if len(matches) != 1:
                self.write_json(409, {"ok": False, "error": "stale_generation"})
                return
            pid = matches[0].get("pid")
            if type(pid) is not int or not 0 < pid <= 2147483647:
                self.write_json(409, {"ok": False, "error": "process_source_invalid"})
                return
            try:
                reply = request_dump(endpoint, self.path, generation=generation, pid=pid,
                                     body=body, binary=binary, json_limit=_PANEL_JSON_MAX_BYTES)
            except DeviceError as error:
                self.write_json(error.status, {"ok": False, "error": error.code, "message": error.message})
                return
            except (HTTPException, OSError, ValueError):
                self.write_json(502, {"ok": False, "error": "process_tools_failed"})
                return
            self.send_response(reply.status)
            self.send_header("Content-Type", reply.content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(reply.body)))
            for name, value in reply.source_headers:
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(reply.body)

        def relay_archive(self, bundle: str, body: bytes) -> None:
            endpoint = self.request_endpoint
            if endpoint is None:
                self.write_json(502, {"ok": False, "error": "device_unavailable"})
                return
            try:
                request = json.loads(body)
                if not isinstance(request, dict) or set(request) - {"categories"}:
                    raise ValueError("invalid export request")
                categories = request.get("categories")
                if categories is not None and (not isinstance(categories, list) or not categories or
                        any(type(c) is not int or not 0 <= c <= 8 for c in categories) or
                        len(set(categories)) != len(categories)):
                    raise ValueError("invalid export categories")
            except (ValueError, UnicodeError):
                self.write_json(400, {"ok": False, "error": "invalid_export_request"})
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            written = 0

            def cancelled():
                try:
                    readable, _, _ = select.select([self.connection], [], [], 0)
                    return bool(readable) and not self.connection.recv(1, socket.MSG_PEEK)
                except OSError:
                    return True

            def write_item(item):
                nonlocal written
                payload = (json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
                if written + len(payload) > ARCHIVE_BUDGET["maxBytes"]:
                    raise DeviceError("export_budget_exceeded", "Archive stream exceeded the original byte budget", status=413)
                self.wfile.write(payload)
                self.wfile.flush()
                written += len(payload)

            try:
                app = ApplicationService(DeviceClient(endpoint, requester=_raw_panel_request))
                result = app.read_archive(bundle, categories=categories, on_page=write_item,
                                          cancelled=cancelled, collect=False)
                write_item({"type": "complete", "coverage": result["coverage"]})
            except DeviceError as error:
                with contextlib.suppress(OSError, DeviceError):
                    write_item({"type": "error", "error": error.code, "message": error.message})
            except (OSError, HTTPException):
                # The caller aborted. Never continue paging or manufacture a complete marker.
                return

        def device_action(self, body: bytes) -> None:
            # Serialize local registry read/modify/write actions from this panel's windows.
            with registry_lock:
                self.registry_action(body)

        def registry_action(self, body: bytes) -> None:
            try:
                request = json.loads(body)
            except (UnicodeDecodeError, json.JSONDecodeError):
                request = None
            if not isinstance(request, dict):
                self.write_json(400, {"error": "invalid_device_request"})
                return
            action = request.get("action")
            if action in {"add", "remove", "rename"} and args.no_saved:
                # --no-saved 是「忽略已保存连接」，此刻写/删配置文件等于自相矛盾：
                # 加进去的设备不会出现在本会话的列表里（池子不含已保存项），看起来像失败。
                self.write_json(400, {"error": "no_saved"})
                return
            if action == "rename":
                if set(request) != {"action", "id", "name"} or not isinstance(request.get("id"), str):
                    self.write_json(400, {"error": "invalid_device_request"})
                    return
                try:
                    name = connection_label(request["name"])
                except ValueError:
                    self.write_json(400, {"error": "invalid_connection_label"})
                    return
                try:
                    registered = next((e for e in device_pool() if e.connection_id.casefold() == request["id"].casefold()), None)
                    if registered is None:
                        self.write_json(404, {"error": "unknown_device"})
                        return
                    renamed = rename_endpoint(request["id"], name, registered=registered)
                except (OSError, ValueError):
                    self.write_json(500, {"error": "connection_save_failed"})
                    return
                if not renamed:
                    self.write_json(404, {"error": "unknown_device"})
                    return
                self.write_json(200, device_records())
                return
            if action == "add":
                udid = request.get("usb")
                try:
                    if udid:
                        endpoint = _pick_usb_endpoint(str(udid))
                    else:
                        endpoint = AppEndpoint.from_url(str(request.get("address") or ""))
                except ValueError:
                    self.write_json(400, {"error": "invalid_address"})
                    return
                probed = probe_endpoint(resolve_endpoint(endpoint), timeout=3)
                if probed.properties.get("status") == "online" and probed.kind != "device":
                    self.write_json(400, {"error": "not_a_device"})
                    return
                save_endpoint(probed)
                # 面板可以从零设备启动，加进来的第一台在线设备直接成为当前设备，
                # 否则 /api/apps 仍然 502（current["endpoint"] 为空）而页面以为已选中。
                if current["endpoint"] is None and probed.properties.get("status") == "online":
                    current["endpoint"] = probed
                    save_selected(probed.connection_id)
                self.write_json(200, device_records())
                return
            if action == "reconnect":
                wanted = str(request.get("id") or "")
                if not wanted and current["endpoint"] is not None:
                    wanted = current["endpoint"].connection_id
                entry = next(
                    (e for e in device_pool() if e.connection_id.casefold() == wanted.casefold()),
                    None,
                )
                if entry is None:
                    self.write_json(404, {"error": "unknown_device"})
                    return
                try:
                    probed = _reconnect_endpoint(entry, timeout=5.0)
                except (ValueError, OSError):
                    self.write_json(502, {"error": "device_unavailable"})
                    return
                if current["endpoint"] is not None and (
                    current["endpoint"].connection_id.casefold() == entry.connection_id.casefold()
                ):
                    current["endpoint"] = probed
                online = probed.properties.get("status") == "online"
                payload = device_records()
                payload["reconnect"] = {
                    "id": probed.connection_id,
                    "online": online,
                    "movedFrom": None if entry.connection_id == probed.connection_id else entry.connection_id,
                    "error": None if online else (probed.properties.get("error") or "unreachable"),
                }
                self.write_json(200, payload)
                return
            target = str(request.get("id") or "")
            if action == "select":
                for entry in device_pool():
                    if entry.connection_id.casefold() == target.casefold():
                        if any(e.connection_id.casefold() == target.casefold() for e in load_saved_endpoints()):
                            save_selected(entry.connection_id)
                        current["endpoint"] = entry
                        self.write_json(200, device_records())
                        return
                self.write_json(404, {"error": "unknown_device"})
                return
            if action == "remove":
                try:
                    removed = remove_endpoint(target)
                except ValueError:
                    removed = False
                if not removed:
                    self.write_json(404, {"error": "unknown_device"})
                    return
                if current["endpoint"] and current["endpoint"].connection_id.casefold() == target.casefold():
                    # 删掉的正是当前设备：落到剩下的第一台可用设备，并把 selected 指针一起搬过去。
                    # 必须排掉 target 本身（同一地址也可能来自 --endpoint，池子里还留着它）
                    # 和 App 面板（kind=="app" 不是设备）。
                    fallback = next(
                        (e for e in device_pool()
                         if e.kind != "app" and e.connection_id.casefold() != target.casefold()),
                        None,
                    )
                    current["endpoint"] = fallback
                    save_selected(fallback.connection_id if fallback else "")
                self.write_json(200, device_records())
                return
            self.write_json(400, {"error": "invalid_device_request"})

        def do_POST(self) -> None:
            if not self.valid_host():
                self.send_error(400)
                return
            allowed = {_PANEL_SETTINGS_ROUTE, _PANEL_DEVICES_ROUTE} | _PANEL_DEVICE_WRITE
            try:
                post_target = urlsplit(self.path)
                post_path = post_target.path
            except ValueError:
                self.send_error(400)
                return
            tools_dump = bool(_PANEL_APP_DUMP_ROUTE.fullmatch(post_path))
            app_settings_route = bool(_PANEL_APP_SETTINGS_ROUTE.fullmatch(post_path))
            webkit_route = _PANEL_APP_WEBKIT_ROUTE.fullmatch(post_path)
            export_route = _PANEL_APP_EXPORT_ROUTE.fullmatch(post_path)
            if post_target.scheme or post_target.netloc or post_target.fragment or ((app_settings_route or webkit_route or export_route) and post_target.query):
                self.send_error(400)
                return
            if self.path not in allowed and not tools_dump and not app_settings_route and not webkit_route and not export_route:
                self.send_error(404)
                return
            if self.headers.get_all("Origin") != [f"http://{self.headers['Host']}"]:
                self.write_json(403, {"error": "origin_required"})
                return
            lengths = self.headers.get_all("Content-Length") or []
            if (len(lengths) != 1 or re.fullmatch(r"[0-9]{1,5}", lengths[0]) is None or
                    self.headers.get("Transfer-Encoding") or
                    self.headers.get_content_type() != "application/json"):
                self.write_json(400, {"error": "invalid_settings"})
                return
            length = int(lengths[0])
            limit = 16 * 1024 if webkit_route else _PANEL_APP_SETTINGS_MAX_BYTES if app_settings_route else _PANEL_SETTINGS_MAX_BYTES
            if not 0 < length <= limit:
                self.write_json(413 if app_settings_route and length > limit else 400,
                                {"error": "app_settings_too_large" if app_settings_route and length > limit else "invalid_settings"})
                return
            try:
                body = self.rfile.read(length)
            except OSError:
                self.write_json(408, {"error": "incomplete_settings"})
                return
            if len(body) != length:
                self.write_json(400, {"error": "incomplete_settings"})
                return
            if not self.bind_request_device():
                return
            if export_route:
                self.relay_archive(export_route[1], body)
                return
            if self.path == _PANEL_SETTINGS_ROUTE:
                self.relay_settings(body)
                return
            if self.path == _PANEL_DEVICES_ROUTE:
                self.device_action(body)
                return
            if webkit_route:
                try:
                    request = json.loads(body)
                    if not isinstance(request,dict) or set(request)!={"deviceId","processGeneration","enabled","redact","allow","deny"}:
                        raise AdvancedToolError("invalid_probe_config",400)
                    if self.request_endpoint is None: raise AdvancedToolError("device_unavailable",502)
                    if request.pop("deviceId") != self.request_endpoint.connection_id: raise AdvancedToolError("device_changed",409)
                    result=write_webkit_probe(self.request_endpoint,webkit_route[1],request.pop("processGeneration"),request,_panel_request)
                except (UnicodeDecodeError,json.JSONDecodeError):
                    self.write_json(400,{"ok":False,"error":"invalid_probe_config"});return
                except AdvancedToolError as exc:
                    self.write_json(exc.status,{"ok":False,"error":exc.error,"detail":exc.detail});return
                except (HTTPException,OSError,ValueError,UsageError,DeviceError):
                    self.write_json(502,{"ok":False,"error":"device_unavailable"});return
                self.write_json(200,result);return
            if app_settings_route:
                try:
                    request = json.loads(body)
                except (UnicodeDecodeError, json.JSONDecodeError):
                    request = None
                if not isinstance(request, dict) or set(request) != {"deviceId", "revision", "settings", "processGenerations"}:
                    self.write_json(400, {"error": "invalid_app_settings"})
                    return
                expected = request.pop("deviceId")
                self.relay_app_settings(post_path, expected, json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
                return
            endpoint = self.request_endpoint
            if not endpoint:
                self.write_json(502, {"error": "device_unavailable"})
                return
            try:
                request = json.loads(body)
            except (UnicodeDecodeError, json.JSONDecodeError):
                request = None
            if not isinstance(request, dict):
                self.write_json(400, {"error": "invalid_request"})
                return
            if tools_dump:
                bundle = post_path.split("/")[3]
                self.relay_dump(bundle, body=body)
                return
            elif self.path in {"/api/apps/relaunch", "/api/apps/stop", "/api/apps/clear"}:
                bundle = str(request.get("bundleId") or "")
                if not _BUNDLE_ID.fullmatch(bundle) or bundle.startswith("com.apple."):
                    self.write_json(400, {"error": "invalid_bundle_id"})
                    return
            else:
                ids = [request.get(key, []) for key in ("add", "remove")]
                if any(not isinstance(value, list) or len(value) > 256 or
                       any(not _BUNDLE_ID.fullmatch(str(item)) for item in value)
                       for value in ids):
                    self.write_json(400, {"error": "invalid_bundle_id"})
                    return
            try:
                code, data = _panel_request(endpoint, self.path, body=body)
            except (HTTPException, OSError, ValueError, UsageError, PanelPayloadTooLarge, DeviceError):
                self.write_json(502, {"error": "device_unavailable"})
                return
            if code not in {200, 400, 401, 403, 404, 409, 500, 504}:
                self.write_json(502, {"error": "device_unavailable"})
                return
            self.write_json(code, data if isinstance(data, dict) else {"error": "device_unavailable"})

        def do_GET(self) -> None:
            if not self.valid_host():
                self.send_error(400)
                return
            if not self.bind_request_device():
                return
            if self.path == _PANEL_SETTINGS_ROUTE:
                self.relay_settings()
                return
            if self.path == _PANEL_DEVICES_ROUTE:
                self.write_json(200, device_records())
                return
            try:
                target = urlsplit(self.path)
            except ValueError:
                self.send_error(400)
                return
            if target.scheme or target.netloc or target.fragment:
                self.send_error(400)
                return
            session_route = _PANEL_SESSION_ROUTE.fullmatch(target.path) and (
                not target.query or target.path.endswith("/events")
            )
            app_events_route = _PANEL_APP_EVENTS_ROUTE.fullmatch(target.path)
            if _PANEL_APP_SETTINGS_ROUTE.fullmatch(target.path):
                query = parse_qs(target.query, keep_blank_values=True)
                if set(query) != {"deviceId"} or len(query["deviceId"]) != 1:
                    self.write_json(400, {"error": "device_identity_required"})
                    return
                self.relay_app_settings(target.path, query["deviceId"][0])
                return
            advanced = _PANEL_APP_ADVANCED_ROUTE.fullmatch(target.path)
            if advanced:
                if self.request_endpoint is None:
                    self.write_json(502, {"ok": False, "error": "device_unavailable"})
                    return
                try:
                    data = read_advanced(self.request_endpoint, advanced[1], advanced[2],
                                         parse_qs(target.query, keep_blank_values=True), _panel_request)
                except AdvancedToolError as exc:
                    self.write_json(exc.status, {"ok": False, "error": exc.error, "detail": exc.detail})
                    return
                except PanelPayloadTooLarge:
                    self.write_json(413, {"ok": False, "error": "response_too_large"})
                    return
                except (HTTPException, OSError, ValueError, UsageError, DeviceError):
                    self.write_json(502, {"ok": False, "error": "device_unavailable"})
                    return
                self.write_json(200, data)
                return
            dump_route = _PANEL_APP_DUMP_READ_ROUTE.fullmatch(target.path)
            if dump_route:
                self.relay_dump(dump_route[1], binary=dump_route[2] in {"download", "image"})
                return
            if not target.query and target.path in {"/", "/index.html"}:
                device_url = self.request_endpoint.connection_id if self.request_endpoint else ""
                metadata = f'<meta name="idh-device-endpoint" content="{device_url}">'.encode()
                body = page.replace(b"<!-- IDH_DEVICE_ENDPOINT -->", metadata)
                kind = "text/html; charset=utf-8"
            elif not target.query and target.path in assets:
                body, kind = assets[target.path]
            elif _PANEL_APP_TOOLS_ROUTE.fullmatch(target.path):
                if self.request_endpoint is None:
                    self.send_error(502)
                    return
                binary = target.path.endswith(("/files/download", "/dump/download", "/dump/image"))
                try:
                    if binary:
                        code, blob, kind = _panel_blob(
                            self.request_endpoint, self.path, accept="application/octet-stream"
                        )
                        if code != 200:
                            try:
                                detail = json.loads(blob) if kind == "application/json" else None
                            except (UnicodeDecodeError, json.JSONDecodeError):
                                detail = None
                            self.write_json(code if code in {400, 401, 404, 409} else 502,
                                          detail if isinstance(detail, dict) else {"error": "process_tools_failed"})
                            return
                        self.write_body(200, blob, kind)
                        return
                    code, data = _panel_request(self.request_endpoint, self.path)
                except PanelPayloadTooLarge:
                    # 应答过大是「取的东西太多」，不是设备掉线：给前端一个可读的原因
                    self.write_json(502, {"error": "response_too_large"})
                    return
                except (HTTPException, OSError, ValueError, UsageError, DeviceError):
                    self.send_error(502)
                    return
                if code != 200:
                    self.write_json(code if code in {400, 401, 404, 409} else 502,
                                    data if isinstance(data, dict) else {"error": "process_tools_failed"})
                    return
                body = json.dumps(data).encode()
                kind = "application/json"
            elif not target.query and _PANEL_APP_ICON_ROUTE.fullmatch(target.path):
                if self.request_endpoint is None:
                    self.send_error(502)
                    return
                try:
                    code, blob, _kind = _panel_blob(self.request_endpoint, self.path)
                except (HTTPException, OSError, ValueError, UsageError, DeviceError):
                    self.send_error(502)
                    return
                if code != 200 or not blob:
                    self.send_error(404)
                    return
                self.write_body(200, blob, "image/png")
                return
            elif session_route or app_events_route or self.path == "/health" or (
                not target.query and target.path in _PANEL_DEVICE_READ
            ):
                if self.request_endpoint is None:
                    self.send_error(502)
                    return
                try:
                    code, data = _panel_request(self.request_endpoint, self.path)
                except PanelPayloadTooLarge:
                    self.write_json(502, {"error": "response_too_large"})
                    return
                except (HTTPException, OSError, ValueError, UsageError, DeviceError):
                    self.send_error(502)
                    return
                if code != 200:
                    self.send_error(code if code in {400, 401, 404} else 502)
                    return
                body = json.dumps(data).encode()
                kind = "application/json"
            else:
                self.send_error(404)
                return
            self.write_body(200, body, kind)

        def log_message(self, *_args: object) -> None:
            return

    try:
        server = ThreadingHTTPServer((host, port), Handler)
    except OSError as exc:
        print(f"idh: {exc}", file=sys.stderr)
        return 1
    print(f"http://{host}:{server.server_port}/", file=sys.stderr, flush=True)
    try:
        with server:
            server.serve_forever()
    except KeyboardInterrupt:
        return 0
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError):
            pass
    parser = build_parser()
    args = parser.parse_args(_normalize_argv(sys.argv[1:] if argv is None else argv))
    try:
        if args.command not in {"update", "settings", "status", "tools"} and not getattr(args, "json", False):
            _run_auto_update(args)
        if args.command == "connect":
            return _run_connect(args)
        if args.command == "disconnect":
            return _run_disconnect(args)
        if args.command == "devices":
            return _run_devices(args)
        if args.command == "reconnect":
            return _run_reconnect(args)
        if args.command == "status":
            return _run_status(args)
        if args.command == "tools":
            return _run_tools(args)
        if args.command == "mcp":
            return _run_mcp(args)
        if args.command == "panel":
            return _run_panel(args)
        if args.command == "call":
            return _run_call(args)
        if args.command == "export":
            return _run_export(args)
        if args.command == "update":
            return _run_update(args)
        if args.command == "settings":
            return _run_settings(args)
    except ValueError as exc:
        print(f"idh: {exc}", file=sys.stderr)
        return 2
    parser.print_help()
    return 0
