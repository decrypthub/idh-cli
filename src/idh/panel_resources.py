"""Panel/native HTTP resources and streaming, separate from device RPC and CLI."""
from __future__ import annotations

import contextlib
import json
import select
import socket
import sys
from http.client import HTTPConnection, HTTPException
from urllib.parse import parse_qs, urlsplit, urlencode

from .application import ApplicationService
from .archive_policy import ARCHIVE_BUDGET
from .device_api import DeviceClient, DeviceError, read_json_bytes, DEVICE_RPC_TIMEOUT_SECONDS
from .device_identity import panel_device_record
from .models import AppEndpoint
from .panel_api import PanelAPI
from .panel_http import is_peer_disconnect
from . import panel_routes as routes
from .process_transport import request_process_resource, valid_generation, download_disposition
from .usbmux import resolve_endpoint

class PayloadTooLarge(Exception):
    """设备应答超过面板代理上限（不是设备掉线，不能报成 device_unavailable）。"""


def request_panel_json(endpoint: AppEndpoint, path: str, *, body: bytes | None = None) -> tuple[int, object]:
    # /api/device is the transport primitive used by the shared facade, never MCP.
    route = urlsplit(path).path
    if route in {"/health", "/api/device"}:
        return raw_json(endpoint, path, body=body)
    allowed = routes.DEVICE_READ if body is None else routes.DEVICE_WRITE
    if not (route in allowed or route == routes.SETTINGS_ROUTE
            or routes.APP_SETTINGS_ROUTE.fullmatch(route)
            or (body is None and routes.APP_EVENTS_ROUTE.fullmatch(route))):
        # Refusal must not even construct/resolve a USB or LAN client.
        return 404, {"ok": False, "error": "unknown_panel_route"}
    return PanelAPI(ApplicationService(DeviceClient(endpoint, requester=raw_json))).request_json(path, body=body)


def raw_json(
    endpoint: AppEndpoint, path: str, *, body: bytes | None = None
) -> tuple[int, object]:
    endpoint = resolve_endpoint(endpoint)
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    is_rpc = urlsplit(path).path == "/api/device"
    timeout = DEVICE_RPC_TIMEOUT_SECONDS if is_rpc else routes.JSON_TIMEOUT_SECONDS
    try:
        with contextlib.closing(HTTPConnection(endpoint.primary_address, endpoint.port, timeout=timeout)) as connection:
            connection.request("GET" if body is None else "POST", path, body=body, headers=headers)
            response = connection.getresponse()
            response_limit = 4 * 1024 * 1024 if is_rpc else routes.JSON_MAX_BYTES
            payload = response.read(response_limit + 1)
            if len(payload) > response_limit:
                print(f"idh: device response too large (>{response_limit} bytes): {path}", file=sys.stderr)
                raise PayloadTooLarge(path)
            return response.status, read_json_bytes(payload) if payload else None
    except TimeoutError as error:
        if is_rpc:
            raise DeviceError("device_timeout", "Device capability request timed out; completion is unconfirmed", {
                "phase": "rpc", "timeoutSeconds": timeout, "operationMayContinue": True}, status=504) from error
        raise


def read_blob(endpoint: AppEndpoint, path: str, *, accept: str = "image/png") -> tuple[int, bytes, str]:
    endpoint = resolve_endpoint(endpoint)
    with contextlib.closing(HTTPConnection(endpoint.primary_address, endpoint.port, timeout=30)) as connection:
        connection.request("GET", path, headers={"Accept": accept})
        response = connection.getresponse()
        return response.status, response.read(), response.headers.get_content_type()


def observe_dump_reply(store, source: dict, path: str, reply, *, attempt_id: str | None = None):
    """Observe the existing source-fenced REST transport, never fabricate a receipt.

    Binary resources deliberately retain their native transport. Device domain
    operations continue through this service -> DeviceClient -> /api/device.
    """
    target = urlsplit(path)
    if target.path.endswith("/dump") and attempt_id:
        store.start_reply(attempt_id, reply)
    elif target.path.endswith("/dump/status"):
        store.observe_status(source, reply)
    elif reply.status == 200 and target.path.endswith(("/dump/download", "/dump/image")):
        query = parse_qs(target.query, keep_blank_values=True)
        image = target.path.endswith("/dump/image")
        key = "name" if image else "kind"
        if len(query.get(key, [])) != 1:
            raise DeviceError("invalid_artifact_locator", status=400)
        kind = "image" if image else query[key][0]
        store.record_bytes(source, kind, query[key][0], reply)



class PanelResourceHandler:
    def relay_settings(self, body: bytes | None = None) -> None:
        endpoint = self.request_endpoint
        if not endpoint:
            self.write_json(502, {"error": "device_unavailable"})
            return
        try:
            code, data = request_panel_json(endpoint, routes.SETTINGS_ROUTE, body=body)
        except (HTTPException, OSError, ValueError, PayloadTooLarge, DeviceError):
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
            code, data = request_panel_json(endpoint, path, body=body)
        except (HTTPException, OSError, ValueError, PayloadTooLarge, DeviceError):
            self.write_json(502, {"error": "device_unavailable"})
            return
        if code not in {200, 400, 401, 403, 404, 409, 413, 500, 503, 504}:
            code, data = 502, {"error": "app_settings_unavailable"}
        self.write_json(code, data if isinstance(data, dict) else {"error": "app_settings_unavailable"})


    def relay_process_resource(self, bundle: str, *, require_generation: bool = False,
                               body: bytes | None = None, binary: bool = False) -> None:
        endpoint = self.request_endpoint
        if endpoint is None:
            self.write_json(502, {"ok": False, "error": "device_unavailable"})
            return
        query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
        generations = query.get("processGeneration", [])
        if ((generations and (len(generations) != 1 or not valid_generation(generations[0])))
                or (require_generation and not generations)):
            self.write_json(409, {"ok": False, "error": "process_generation_required"})
            return
        # The same request's bound health snapshot is an independent authority
        # for expected PID. Request metadata alone is never a source receipt.
        health = self.request_health
        apps = health.get("apps") if isinstance(health, dict) else None
        matches = [item for item in apps if isinstance(item, dict) and item.get("bundleId") == bundle
                   and (not generations or item.get("processGeneration") == generations[0])] if isinstance(apps, list) else []
        if not matches:
            self.write_json(409, {"ok": False, "error": "stale_generation" if generations else "not_online"})
            return
        if len(matches) != 1:
            self.write_json(409, {"ok": False, "error": "ambiguous_process"})
            return
        generation = matches[0].get("processGeneration")
        pid = matches[0].get("pid")
        if not valid_generation(generation) or type(pid) is not int or not 0 < pid <= 2147483647:
            self.write_json(409, {"ok": False, "error": "process_source_invalid"})
            return
        # Keep every original query parameter and any explicit G unchanged.
        # Files/Symbols without a public G bind only a unique live process;
        # the internal request always carries the captured generation.
        path = self.path
        if not generations:
            path += ("&" if "?" in path else "?") + urlencode({"processGeneration": generation})
        is_dump = "/tools/dump" in urlsplit(path).path
        source = {"deviceId": endpoint.connection_id,
                  "ownershipKey": panel_device_record(endpoint, "")["preferenceKey"],
                  "bundleId": bundle, "processGeneration": generation, "pid": pid}
        attempt_id = None
        def ledger_warning(error):
            self.artifact_store.last_error = str(error)
            print(f"idh: PC artifact ledger: {error}", file=sys.stderr)
        if is_dump and body is not None:
            try:
                modes = query.get("mode", ["bin"])
                if len(modes) == 1:
                    attempt_id = self.artifact_store.begin(source, modes[0])
            except (DeviceError, OSError, ValueError) as error:
                ledger_warning(error)
        try:
            reply = request_process_resource(endpoint, path, generation=generation, pid=pid,
                                             body=body, binary=binary, json_limit=routes.JSON_MAX_BYTES)
        except DeviceError as error:
            if attempt_id:
                try:
                    self.artifact_store.unconfirmed(attempt_id, error.code)
                except (DeviceError, OSError, ValueError) as ledger_error:
                    ledger_warning(ledger_error)
            self.write_json(error.status, {"ok": False, "error": error.code, "message": error.message})
            return
        except (HTTPException, OSError, ValueError) as error:
            if attempt_id:
                try:
                    self.artifact_store.unconfirmed(attempt_id, "transport_unconfirmed: " + type(error).__name__)
                except (DeviceError, OSError, ValueError) as ledger_error:
                    ledger_warning(ledger_error)
            self.write_json(502, {"ok": False, "error": "process_tools_failed"})
            return
        if is_dump:
            try:
                observe_dump_reply(
                    self.artifact_store, source, path, reply, attempt_id=attempt_id)
            except (DeviceError, OSError, ValueError, StopIteration) as error:
                # Ledger/cache failures never turn a successful original download
                # into a fake failure. The local history exposes this warning.
                ledger_warning(error)
        self.send_response(reply.status)
        self.send_header("Content-Type", reply.content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(reply.body)))
        if binary and reply.status == 200 and reply.download_name:
            self.send_header("Content-Disposition", download_disposition(reply.download_name))
        for name, value in reply.source_headers:
            self.send_header(name, value)
        self.end_headers()
        self.write_bytes(reply.body)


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
            except OSError as error:
                if is_peer_disconnect(error):
                    return True
                raise

        def write_item(item):
            nonlocal written
            payload = (json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
            if written + len(payload) > ARCHIVE_BUDGET["maxBytes"]:
                raise DeviceError("export_budget_exceeded", "Archive stream exceeded the original byte budget", status=413)
            self.write_bytes(payload)
            self.flush_body()
            written += len(payload)

        try:
            app = ApplicationService(DeviceClient(endpoint, requester=raw_json))
            result = app.read_archive(bundle, categories=categories, on_page=write_item,
                                      cancelled=cancelled, collect=False)
            write_item({"type": "complete", "coverage": result["coverage"]})
        except DeviceError as error:
            # A device/domain failure is an explicit incomplete stream, never a
            # complete marker. Non-client I/O failures must remain observable.
            write_item({"type": "error", "error": error.code, "message": error.message})


