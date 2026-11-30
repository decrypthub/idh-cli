"""Connection selection and the panel's local device registry.

No device operations, HTTP handlers or CLI argument parsing live here.
"""
from __future__ import annotations

import threading
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor

from .config import (load_saved_endpoints, load_selected, replace_endpoint,
                     rename_endpoint, save_endpoint, save_selected, remove_endpoint)
from .device_identity import connection_label, panel_device_record
from .gateway import resolve_target
from .http_mcp import probe_endpoint
from .models import AppEndpoint
from .usbmux import UsbMuxError, resolve_endpoint, usb_endpoint, usbmux_devices

def manual_endpoints(values: Sequence[str], *, include_saved: bool = True) -> list[AppEndpoint]:
    endpoints = list(load_saved_endpoints()) if include_saved else []
    seen = {endpoint.connection_id.casefold() for endpoint in endpoints}
    for value in values:
        if value == "usb" or value.startswith("usb:"):
            manual = pick_usb_endpoint(value[4:] or None)
        else:
            manual = AppEndpoint.from_url(value)
        key = manual.connection_id.casefold()
        if key in seen or any(e.kind == "device" and not manual.properties.get("input_path", "").rstrip("/").removesuffix("/api/device")
                              and e.base_url.casefold() == manual.base_url.casefold() for e in endpoints):
            continue
        endpoints.append(manual)
        seen.add(key)
    return endpoints


def pick_usb_endpoint(udid: str | None = None) -> AppEndpoint:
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


def probed_endpoints(endpoints: Sequence[AppEndpoint], *, timeout: float = 1.0) -> list[AppEndpoint]:
    if not endpoints:
        return []
    with ThreadPoolExecutor(max_workers=min(8, len(endpoints))) as pool:
        return list(pool.map(lambda e: probe_endpoint(resolve_endpoint(e), timeout=timeout), endpoints))


def reconnect_endpoint(entry: AppEndpoint, *, timeout: float = 5.0) -> AppEndpoint:
    """重连一台已保存设备：重新解析转发地址并探活，地址漂移时原地改写保存项。

    USB 的 loopback 转发口在设备重新挂载后会变，所以探活必须走 resolve_endpoint；
    解析出的地址和保存项不一致时用一次写入替换，避免保存项一直指向已经退出的端口。
    面板与 CLI 共用这一处实现，两边看到的是同一份结果。
    """
    probed = probe_endpoint(resolve_endpoint(entry), timeout=timeout)
    if entry.kind in {"device", "app"} and probed.kind in {"device", "app"} and entry.kind != probed.kind:
        raise ValueError("connection product kind changed; original connection preserved")
    if probed.connection_id.casefold() != entry.connection_id.casefold():
        replace_endpoint(entry.connection_id, probed)
    return probed


def saved_devices() -> list[AppEndpoint]:
    return [entry for entry in load_saved_endpoints() if entry.kind != "app"]


def resolve_saved_device(target: str | None, *, command: str) -> AppEndpoint:
    """在已保存设备里定位一台（不要求在线——重连正是为了把离线的捞回来）。"""
    saved = saved_devices()
    if not saved:
        raise SystemExit(f"idh: no saved device for {command}; run: idh connect <device IP>:8088")
    if target and target.strip():
        matches = [entry for entry in saved if address_matches(entry, target)]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise SystemExit(
                f"idh: {target} matches multiple saved devices; pass one address or connection id\n"
                + "\n".join(f"  {endpoint_label(entry)}" for entry in matches)
            )
        raise SystemExit(
            f"idh: no saved device matches {target}\n"
            + "\n".join(f"  {endpoint_label(entry)}" for entry in saved)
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
        + "\n".join(f"  {endpoint_label(entry)}" for entry in saved)
    )


def endpoint_label(endpoint: AppEndpoint) -> str:
    kind = endpoint.kind or "unrecognized"
    name = "idhjd" if endpoint.kind == "device" else endpoint.app_name
    return f"{endpoint.key}: {endpoint.primary_address}:{endpoint.port} ({kind}, {name})"


def address_matches(endpoint: AppEndpoint, value: str) -> bool:
    folded = value.strip().casefold()
    return folded in {
        f"{endpoint.primary_address}:{endpoint.port}".casefold(),
        endpoint.base_url.casefold(),
        endpoint.connection_id.casefold(),
        endpoint.key.casefold(),
    }


def resolve_device(
    endpoints: Sequence[AppEndpoint], target: str | None, *, command: str
) -> AppEndpoint:
    """解析一条连接。地址、连接 ID 或 App 的 bundle 都可以。未指定时只用唯一在线连接。"""
    probed = probed_endpoints(endpoints)
    if target and target.strip():
        matches = [endpoint for endpoint in probed if address_matches(endpoint, target)]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise SystemExit(
                f"idh: {target} matches multiple connections; pass one address or connection id\n"
                + "\n".join(f"  {endpoint_label(endpoint)}" for endpoint in matches)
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
            + "\n".join(f"  {endpoint_label(endpoint)}" for endpoint in online)
        )
    offline = ", ".join(endpoint.base_url for endpoint in probed) or "none saved"
    raise SystemExit(
        f"idh: no online connection for {command} ({offline})\n"
        f"  idh connect <device IP>:8088"
    )


def usb_available(endpoints: Sequence[AppEndpoint]) -> list[dict]:
    saved = {endpoint.properties.get("usb_udid") for endpoint in endpoints}
    try:
        devices = usbmux_devices(timeout=1.0)
    except UsbMuxError:
        return []
    return [device for device in devices if device["udid"] not in saved]


class RegistryError(ValueError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class PanelConnections:
    """A panel's selection; saved profile writes retain the configuration CAS/locks."""
    def __init__(self, manual, selected, *, no_saved=False):
        self.manual = list(manual)
        self.selected = selected
        self.no_saved = no_saved
        self.lock = threading.RLock()

    def pool(self) -> list[AppEndpoint]:
        merged = {e.connection_id.casefold(): e for e in self.manual}
        if not self.no_saved:
            for entry in load_saved_endpoints():
                if entry.kind != "app":
                    merged[entry.connection_id.casefold()] = entry
        return list(merged.values())

    def records(self) -> dict:
        saved = self.pool()
        probed = [item for item in probed_endpoints(saved, timeout=3.0) if item.kind != "app"]
        for observed in probed:
            for index, entry in enumerate(self.manual):
                if entry.base_url == observed.base_url:
                    self.manual[index] = observed
        selected = self.selected.connection_id if self.selected else ""
        return {"devices": [panel_device_record(item, selected) for item in probed],
                "usb": [device["udid"] for device in usb_available(saved)], "selected": selected}

    def apply(self, request: object) -> dict:
        with self.lock:
            return self._apply(request)

    def _apply(self, request: object) -> dict:
        if not isinstance(request, dict):
            raise RegistryError("invalid_device_request")
        action = request.get("action")
        if action in {"add", "remove", "rename"} and self.no_saved:
            raise RegistryError("no_saved")
        if action == "rename":
            if set(request) != {"action", "id", "name"} or not isinstance(request.get("id"), str):
                raise RegistryError("invalid_device_request")
            try:
                name = connection_label(request["name"])
            except ValueError as error:
                raise RegistryError("invalid_connection_label") from error
            try:
                registered = next((e for e in self.pool() if e.connection_id.casefold() == request["id"].casefold()), None)
                if registered is None:
                    raise RegistryError("unknown_device")
                renamed = rename_endpoint(request["id"], name, registered=registered)
            except RegistryError:
                raise
            except (OSError, ValueError) as error:
                raise RegistryError("connection_save_failed") from error
            if not renamed:
                raise RegistryError("unknown_device")
            return self.records()
        if action == "add":
            udid = request.get("usb")
            try:
                endpoint = pick_usb_endpoint(str(udid)) if udid else AppEndpoint.from_url(str(request.get("address") or ""))
            except ValueError as error:
                raise RegistryError("invalid_address") from error
            try:
                probed = probe_endpoint(resolve_endpoint(endpoint), timeout=3)
            except ValueError as error:
                raise RegistryError("invalid_device_identity") from error
            if probed.properties.get("status") == "online" and probed.kind != "device":
                raise RegistryError("not_a_device")
            save_endpoint(probed)
            if self.selected is None and probed.properties.get("status") == "online":
                self.selected = probed
                save_selected(probed.connection_id)
            return self.records()
        if action == "reconnect":
            wanted = str(request.get("id") or "")
            if not wanted and self.selected is not None:
                wanted = self.selected.connection_id
            entry = next((e for e in self.pool() if e.connection_id.casefold() == wanted.casefold()), None)
            if entry is None:
                raise RegistryError("unknown_device")
            try:
                probed = reconnect_endpoint(entry, timeout=5.0)
            except (ValueError, OSError) as error:
                raise RegistryError("device_unavailable") from error
            if self.selected is not None and self.selected.connection_id.casefold() == entry.connection_id.casefold():
                self.selected = probed
            online = probed.properties.get("status") == "online"
            payload = self.records()
            payload["reconnect"] = {"id": probed.connection_id, "online": online,
                "movedFrom": None if entry.connection_id == probed.connection_id else entry.connection_id,
                "error": None if online else (probed.properties.get("error") or "unreachable")}
            return payload
        target = str(request.get("id") or "")
        if action == "select":
            for entry in self.pool():
                if entry.connection_id.casefold() == target.casefold():
                    if not self.no_saved and any(e.connection_id.casefold() == target.casefold() for e in load_saved_endpoints()):
                        save_selected(entry.connection_id)
                    self.selected = entry
                    return self.records()
            raise RegistryError("unknown_device")
        if action == "remove":
            try:
                removed = remove_endpoint(target)
            except ValueError:
                removed = False
            if not removed:
                raise RegistryError("unknown_device")
            if self.selected and self.selected.connection_id.casefold() == target.casefold():
                self.selected = next((e for e in self.pool() if e.kind != "app" and e.connection_id.casefold() != target.casefold()), None)
                save_selected(self.selected.connection_id if self.selected else "")
            return self.records()
        raise RegistryError("invalid_device_request")
