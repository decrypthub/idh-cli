"""Loopback panel HTTP host. CLI only composes this entry point."""
from __future__ import annotations

import argparse
import json
import re
import sys
from http.client import HTTPException
from http.server import ThreadingHTTPServer
from importlib.resources import files
from urllib.parse import parse_qs, parse_qsl, quote, urlencode, urlsplit

from . import connections, panel_resources as resources, panel_routes as routes
from .application import ApplicationService
from .artifact_store import ArtifactStore
from .config import load_selected, load_saved_endpoints
from .contract import DEVICE_PRODUCT_CONTRACT, device_contract_matches
from .device_api import DeviceError, read_json_bytes
from .device_identity import panel_device_record
from .host_workspace import (HostWorkspaceError, MAX_BYTES as HOST_WORKSPACE_MAX_BYTES,
                             export_workspace, restore_workspace, diagnostics as host_diagnostics)
from .panel_tools import write_webkit_probe, AdvancedToolError, read_advanced
from .panel_http import PanelHTTPHandler

def run_panel(args: argparse.Namespace) -> int:
    # manual_endpoints 只放命令行显式给的，device_pool 用它区分「本次指定」和「从配置读到的」：
    # 后者必须每次重读文件，否则面板删掉设备后列表要等重启才消失。
    manual_endpoints = connections.manual_endpoints(args.endpoint, include_saved=False)
    endpoints = connections.manual_endpoints(args.endpoint, include_saved=not args.no_saved)
    try:
        endpoint = connections.resolve_device(endpoints, None, command="panel")
    except SystemExit:
        # 多设备在线不报错退出：取第一台在线设备，页面里可切换
        endpoint = next(
            (e for e in connections.probed_endpoints(endpoints)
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
    manual_endpoints = connections.probed_endpoints(manual_endpoints)
    registry = connections.PanelConnections(manual_endpoints, endpoint, no_saved=args.no_saved)
    store = ArtifactStore()

    try:
        if registry.selected is not None:
            code, health = resources.request_panel_json(registry.selected, "/health")
            if code != 200 or not isinstance(health, dict) or health.get("service") != "idhjd":
                print("idh: panel serves a device connection", file=sys.stderr)
                return 2
    except (HTTPException, OSError, ValueError, resources.PayloadTooLarge, DeviceError) as exc:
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
    except (HTTPException, OSError, ValueError, DeviceError) as exc:
        print(str(exc), file=sys.stderr)
        return 2

    class Handler(resources.PanelResourceHandler, PanelHTTPHandler):
        artifact_store = store

        def device_action(self, body: bytes) -> None:
            try:
                request = json.loads(body)
            except (UnicodeError, ValueError):
                self.write_json(400, {"error": "invalid_device_request"})
                return
            try:
                self.write_json(200, registry.apply(request))
            except connections.RegistryError as error:
                status = {"unknown_device": 404, "connection_save_failed": 500,
                          "device_unavailable": 502}.get(error.code, 400)
                self.write_json(status, {"error": error.code})
            except (OSError, ValueError) as error:
                self.write_json(409, {"error": "saved_configuration_unavailable", "message": str(error)})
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
            self.write_bytes(body)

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
            endpoint = registry.selected
            if wanted:
                try:
                    endpoint = next((e for e in registry.pool()
                                     if e.connection_id.casefold() == wanted.casefold()), None)
                except (OSError, ValueError) as error:
                    self.write_json(409, {"error": "saved_configuration_unavailable", "message": str(error)})
                    return False
                if endpoint is None:
                    self.write_json(409, {"error": "unknown_device"})
                    return False
            # Keep the local shell/assets available for offline connection recovery.
            # Remote device operations still require the pinned contract below.
            if (endpoint is not None
                    and target.path not in {"/", "/index.html", "/health", "/api/devices"}
                    and target.path not in assets and not routes.APP_ARTIFACT_ROUTE.fullmatch(target.path)):
                # Registry entries carry addresses, not trusted version receipts. Revalidate
                # this pinned device, including after a daemon replacement on the same port.
                try:
                    code, health = resources.request_panel_json(endpoint, "/health")
                except (HTTPException, OSError, ValueError, resources.PayloadTooLarge, DeviceError):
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
                # Agent query decoding is percent-only, not HTML form decoding.
                # Keep spaces as %20 and literal plus signs as %2B.
                query = urlencode([(k, v) for k, v in pairs if k != "__idhDevice"], quote_via=quote)
                self.path = target.path + ("?" + query if query else "")
            return True

        def host_workspace_request(self) -> bool:
            try:
                target = urlsplit(self.path)
            except ValueError:
                return False
            routes = {"/api/host-workspace/backup", "/api/host-workspace/diagnostics", "/api/host-workspace/restore"}
            if target.path not in routes:
                return False
            try:
                if target.scheme or target.netloc or target.fragment or target.query:
                    raise HostWorkspaceError("invalid_host_workspace_request")
                if target.path.endswith("/restore"):
                    if self.command != "POST":
                        raise HostWorkspaceError("method_not_allowed", 405)
                    if args.no_saved:
                        raise HostWorkspaceError("saved_configuration_disabled", 409)
                    if self.headers.get_all("Origin") != [f"http://{self.headers['Host']}"]:
                        self.discard_rejected_body(HOST_WORKSPACE_MAX_BYTES)
                        raise HostWorkspaceError("origin_required", 403)
                    lengths = self.headers.get_all("Content-Length") or []
                    if (len(lengths) != 1 or re.fullmatch(r"[0-9]{1,6}", lengths[0]) is None
                            or self.headers.get("Transfer-Encoding")):
                        raise HostWorkspaceError("invalid_host_workspace_request")
                    if self.headers.get_content_type() != "application/json":
                        self.discard_rejected_body(HOST_WORKSPACE_MAX_BYTES)
                        raise HostWorkspaceError("invalid_host_workspace_request")
                    length = int(lengths[0])
                    if not 0 < length <= HOST_WORKSPACE_MAX_BYTES:
                        raise HostWorkspaceError("configuration_too_large", 413)
                    body = self.read_body(length)
                    if len(body) != length:
                        raise HostWorkspaceError("incomplete_host_workspace_request")
                    try:
                        request = read_json_bytes(body)
                    except (ValueError, DeviceError) as error:
                        raise HostWorkspaceError("invalid_workspace_backup") from error
                    with registry.lock:
                        result = restore_workspace(request)
                        selected = load_selected()
                        registry.selected = next((item for item in registry.pool()
                            if item.connection_id == selected), None)
                elif self.command != "GET":
                    raise HostWorkspaceError("method_not_allowed", 405)
                elif target.path.endswith("/backup"):
                    with registry.lock:
                        result = export_workspace()
                else:
                    result = host_diagnostics(registry.pool(), resources.request_panel_json)
                self.write_json(200, result)
            except HostWorkspaceError as error:
                self.write_json(error.status, {"ok": False, "error": error.code})
            except (OSError, ValueError, DeviceError):
                self.write_json(500, {"ok": False, "error": "host_workspace_unavailable"})
            return True

        def do_POST(self) -> None:
            self.dispatch_started = True
            if not self.valid_host():
                self.send_error(400)
                return
            if self.host_workspace_request():
                return
            allowed = {routes.SETTINGS_ROUTE, routes.DEVICES_ROUTE} | routes.DEVICE_WRITE
            try:
                post_target = urlsplit(self.path)
                post_path = post_target.path
            except ValueError:
                self.send_error(400)
                return
            tools_dump = bool(routes.APP_DUMP_ROUTE.fullmatch(post_path))
            app_settings_route = bool(routes.APP_SETTINGS_ROUTE.fullmatch(post_path))
            webkit_route = routes.APP_WEBKIT_ROUTE.fullmatch(post_path)
            export_route = routes.APP_EXPORT_ROUTE.fullmatch(post_path)
            if post_target.scheme or post_target.netloc or post_target.fragment or ((app_settings_route or webkit_route or export_route) and post_target.query):
                self.send_error(400)
                return
            if self.path not in allowed and not tools_dump and not app_settings_route and not webkit_route and not export_route:
                self.send_error(404)
                return
            if self.headers.get_all("Origin") != [f"http://{self.headers['Host']}"]:
                limit = 16 * 1024 if webkit_route else routes.APP_SETTINGS_MAX_BYTES if app_settings_route else routes.SETTINGS_MAX_BYTES
                self.discard_rejected_body(limit)
                self.write_json(403, {"error": "origin_required"})
                return
            lengths = self.headers.get_all("Content-Length") or []
            if (len(lengths) != 1 or re.fullmatch(r"[0-9]{1,5}", lengths[0]) is None or
                    self.headers.get("Transfer-Encoding")):
                self.write_json(400, {"error": "invalid_settings"})
                return
            limit = 16 * 1024 if webkit_route else routes.APP_SETTINGS_MAX_BYTES if app_settings_route else routes.SETTINGS_MAX_BYTES
            if self.headers.get_content_type() != "application/json":
                # The refusal is still 400 and never reaches device dispatch.
                # As with missing Origin, unread bounded bytes would let Windows
                # reset the socket before its caller receives that refusal.
                self.discard_rejected_body(limit)
                self.write_json(400, {"error": "invalid_settings"})
                return
            length = int(lengths[0])
            if not 0 < length <= limit:
                self.write_json(413 if app_settings_route and length > limit else 400,
                                {"error": "app_settings_too_large" if app_settings_route and length > limit else "invalid_settings"})
                return
            try:
                body = self.read_body(length)
            except TimeoutError:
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
            if self.path == routes.SETTINGS_ROUTE:
                self.relay_settings(body)
                return
            if self.path == routes.DEVICES_ROUTE:
                self.device_action(body)
                return
            if webkit_route:
                try:
                    request = json.loads(body)
                    if not isinstance(request,dict) or set(request)!={"deviceId","processGeneration","enabled","redact","allow","deny"}:
                        raise AdvancedToolError("invalid_probe_config",400)
                    if self.request_endpoint is None: raise AdvancedToolError("device_unavailable",502)
                    if request.pop("deviceId") != self.request_endpoint.connection_id: raise AdvancedToolError("device_changed",409)
                    result=write_webkit_probe(self.request_endpoint,webkit_route[1],request.pop("processGeneration"),request,resources.request_panel_json)
                except (UnicodeDecodeError,json.JSONDecodeError):
                    self.write_json(400,{"ok":False,"error":"invalid_probe_config"});return
                except AdvancedToolError as exc:
                    self.write_json(exc.status,{"ok":False,"error":exc.error,"detail":exc.detail});return
                except (HTTPException,OSError,ValueError,DeviceError):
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
                self.relay_process_resource(bundle, require_generation=True, body=body)
                return
            elif self.path in {"/api/apps/relaunch", "/api/apps/stop", "/api/apps/clear"}:
                bundle = str(request.get("bundleId") or "")
                if not routes.BUNDLE_ID.fullmatch(bundle) or bundle.startswith("com.apple."):
                    self.write_json(400, {"error": "invalid_bundle_id"})
                    return
            else:
                ids = [request.get(key, []) for key in ("add", "remove")]
                if any(not isinstance(value, list) or len(value) > 256 or
                       any(not routes.BUNDLE_ID.fullmatch(str(item)) for item in value)
                       for value in ids):
                    self.write_json(400, {"error": "invalid_bundle_id"})
                    return
            try:
                code, data = resources.request_panel_json(endpoint, self.path, body=body)
            except (HTTPException, OSError, ValueError, resources.PayloadTooLarge, DeviceError):
                self.write_json(502, {"error": "device_unavailable"})
                return
            if code not in {200, 400, 401, 403, 404, 409, 500, 504}:
                self.write_json(502, {"error": "device_unavailable"})
                return
            self.write_json(code, data if isinstance(data, dict) else {"error": "device_unavailable"})

        def do_GET(self) -> None:
            self.dispatch_started = True
            if not self.valid_host():
                self.send_error(400)
                return
            if self.host_workspace_request():
                return
            # Refuse unknown local routes before even probing a pinned device.
            # Only current facade/resources are eligible for device resolution.
            try:
                requested = urlsplit(self.path)
            except ValueError:
                self.send_error(400)
                return
            if requested.scheme or requested.netloc or requested.fragment:
                self.send_error(400)
                return
            if not (requested.path in {"/", "/index.html", "/health", routes.SETTINGS_ROUTE, routes.DEVICES_ROUTE}
                    or requested.path in assets or requested.path in routes.DEVICE_READ
                    or any(route.fullmatch(requested.path) for route in (
                        routes.APP_ARTIFACT_ROUTE, routes.APP_SETTINGS_ROUTE, routes.APP_EVENTS_ROUTE,
                        routes.APP_ADVANCED_ROUTE, routes.APP_PROCESS_READ_ROUTE, routes.APP_ICON_ROUTE))):
                self.send_error(404)
                return
            if not self.bind_request_device():
                return
            if self.path == routes.SETTINGS_ROUTE:
                self.relay_settings()
                return
            if self.path == routes.DEVICES_ROUTE:
                try:
                    self.write_json(200, registry.records())
                except (OSError, ValueError) as error:
                    self.write_json(409, {"error": "saved_configuration_unavailable", "message": str(error)})
                return
            try:
                target = urlsplit(self.path)
            except ValueError:
                self.send_error(400)
                return
            if target.scheme or target.netloc or target.fragment:
                self.send_error(400)
                return
            artifact_route = routes.APP_ARTIFACT_ROUTE.fullmatch(target.path)
            if artifact_route:
                endpoint = self.request_endpoint
                if endpoint is None or target.query:
                    self.write_json(400, {"ok": False, "error": "artifact_device_required"})
                    return
                # Only the registered endpoint supplies ownership. A browser can
                # select a known connection, never submit/invent its physical key.
                ownership_key = panel_device_record(endpoint, "")["preferenceKey"]
                try:
                    if artifact_route[2]:
                        item, raw = self.artifact_store.download(artifact_route[2], ownership_key, artifact_route[1])
                        self.send_response(200)
                        self.send_header("Content-Type", item["contentType"])
                        self.send_header("Content-Length", str(len(raw)))
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Content-Disposition", 'attachment; filename="' + item["filename"].encode("ascii", "replace").decode() + '"')
                        self.send_header("X-IDH-Artifact-Source", "pc-verified-cache")
                        self.send_header("X-IDH-Artifact-Sha256", item["sha256"])
                        for name, value in item["receipt"]["headers"]:
                            self.send_header(name, value)
                        self.end_headers()
                        self.write_bytes(raw)
                    else:
                        self.write_json(200, ApplicationService.artifact_history(self.artifact_store, ownership_key, artifact_route[1]))
                except DeviceError as error:
                    self.write_json(error.status, {"ok": False, "error": error.code, "message": error.message, "detail": error.details})
                except OSError as error:
                    self.write_json(503, {"ok": False, "error": "artifact_storage_unavailable", "message": str(error)})
                return
            app_events_route = routes.APP_EVENTS_ROUTE.fullmatch(target.path)
            if routes.APP_SETTINGS_ROUTE.fullmatch(target.path):
                query = parse_qs(target.query, keep_blank_values=True)
                if set(query) != {"deviceId"} or len(query["deviceId"]) != 1:
                    self.write_json(400, {"error": "device_identity_required"})
                    return
                self.relay_app_settings(target.path, query["deviceId"][0])
                return
            advanced = routes.APP_ADVANCED_ROUTE.fullmatch(target.path)
            if advanced:
                if self.request_endpoint is None:
                    self.write_json(502, {"ok": False, "error": "device_unavailable"})
                    return
                try:
                    data = read_advanced(self.request_endpoint, advanced[1], advanced[2],
                                         parse_qs(target.query, keep_blank_values=True), resources.request_panel_json)
                except AdvancedToolError as exc:
                    self.write_json(exc.status, {"ok": False, "error": exc.error, "detail": exc.detail})
                    return
                except resources.PayloadTooLarge:
                    self.write_json(413, {"ok": False, "error": "response_too_large"})
                    return
                except (HTTPException, OSError, ValueError, DeviceError):
                    self.write_json(502, {"ok": False, "error": "device_unavailable"})
                    return
                self.write_json(200, data)
                return
            process_route = routes.APP_PROCESS_READ_ROUTE.fullmatch(target.path)
            if process_route:
                resource = process_route[2]
                self.relay_process_resource(process_route[1], require_generation=resource.startswith("dump/"),
                    binary=resource in {"files/download", "dump/download", "dump/image"})
                return
            if not target.query and target.path in {"/", "/index.html"}:
                device_url = self.request_endpoint.connection_id if self.request_endpoint else ""
                metadata = f'<meta name="idh-device-endpoint" content="{device_url}">'.encode()
                body = page.replace(b"<!-- IDH_DEVICE_ENDPOINT -->", metadata)
                kind = "text/html; charset=utf-8"
            elif not target.query and target.path in assets:
                body, kind = assets[target.path]
            elif not target.query and routes.APP_ICON_ROUTE.fullmatch(target.path):
                if self.request_endpoint is None:
                    self.send_error(502)
                    return
                try:
                    code, blob, _kind = resources.read_blob(self.request_endpoint, self.path)
                except (HTTPException, OSError, ValueError, DeviceError):
                    self.send_error(502)
                    return
                if code != 200 or not blob:
                    self.send_error(404)
                    return
                self.write_body(200, blob, "image/png")
                return
            elif app_events_route or self.path == "/health" or (
                not target.query and target.path in routes.DEVICE_READ
            ):
                if self.request_endpoint is None:
                    self.send_error(502)
                    return
                try:
                    code, data = resources.request_panel_json(self.request_endpoint, self.path)
                except resources.PayloadTooLarge:
                    self.write_json(502, {"error": "response_too_large"})
                    return
                except (HTTPException, OSError, ValueError, DeviceError):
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

