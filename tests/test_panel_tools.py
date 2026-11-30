from __future__ import annotations
from idh import connections, panel_resources

from idh.contract import DEVICE_PRODUCT_CONTRACT

import copy
import json

import pytest

from idh.models import AppEndpoint
from domain_fixture import CallLog, health, catalogue, success, failure
from idh.panel_tools import AdvancedToolError, read_advanced

BUNDLE = "com.example.fixture"
ENDPOINT = AppEndpoint.from_url("http://127.0.0.1:12345")
IDENTITY = {"ok": True, "bundleId": BUNDLE, "pid": 4242, "processGeneration": "generation-a", "agentBuild": "fixture"}


class Native:
    def __init__(self, change=None, legacy=False):
        self.calls = CallLog()
        self.change = change
        self.legacy = legacy

    def __call__(self, endpoint, path, *, body=None):
        assert endpoint is ENDPOINT
        if path == "/health":
            return 200, health()
        assert path == "/api/device"
        request = json.loads(body)
        name, arguments = request["operation"], request["arguments"]
        if name == "capabilities.list":
            return 200, success(request, catalogue(["get_process_identity", "get_app_settings"],
                ["get_stats", "get_diag"], process="bundleId" in arguments))
        self.calls.request = request
        self.calls.append((name, arguments))
        assert arguments["bundleId"] == BUNDLE
        if name not in {"get_process_identity", "get_app_settings"}:
            assert arguments["processGeneration"] == "generation-a"
        assert not name.startswith(("set_", "clear_", "start_"))
        values = {
            "get_process_identity": copy.deepcopy(IDENTITY),
            "get_stats": {"process": {"pid": 4242, "bundleId": BUNDLE, "processName": "Fixture"},
                          "capture": {"DIGEST": False}, "futureStats": {"keep": True}},
            "get_app_settings": {"ok": True, "bundleId": BUNDLE, "revision": "revision-a", "processGenerations": [],
                "settings": {"schemaVersion": 2, "capture": {"groups": {}},
                    "noise": {"crypto": {"enabled": False, "patterns": ["keep exact string"]}, "sys": {"enabled": True, "patterns": []}},
                    "spoof": {"jb": {"on": True, "paths": ["/fixture"], "schemes": [], "images": []}, "anti_debug": {"on": False},
                              "device": {"on": False, "hw_machine": "", "hw_model": "", "os_version": "", "device_name": "", "idfv": "", "idfa": ""}},
                    "logging": {"maxEntries": 2000, "maxFileBytes": 52428800}}},
            "get_diag": {"board": arguments.get("board", "all"), "diag": "literal\n诊断\n",
                         "unhooked": "symbol_a", "pipeline": {"dropped": 0}},
        }
        value = values[name]
        if self.change:
            changed = self.change(name, arguments, value, self.calls)
            if changed is not None:
                return changed
        if self.legacy:
            return 200, {"jsonrpc": "2.0", "id": 1, "result": {"content": [], "structuredContent": value, "isError": 1}}
        return 200, success(request, value)


def test_process_reads_single_canonical_result_without_shape_adapters():
    native = Native()
    result = read_advanced(ENDPOINT, BUNDLE, "process", {}, native)
    assert result["data"]["process"]["processName"] == "Fixture"
    assert result["data"]["futureStats"] == {"keep": True}
    assert result["source"]["deviceId"] == ENDPOINT.mcp_url
    assert result["source"]["processGeneration"] == "generation-a"
    assert result["processGenerationVerified"] is True and result["atomic"] is False
    assert "warnings" not in result
    assert [name for name, _ in native.calls] == ["get_process_identity", "get_stats", "get_process_identity"]
    assert native.calls[-1][1]["processGeneration"] == "generation-a"


def test_standard_agent_results_need_no_legacy_fallback():
    result = read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(legacy=False))
    assert "warnings" not in result


def test_previous_nested_numeric_envelope_is_rejected_not_adapted():
    with pytest.raises(AdvancedToolError, match="device_protocol_mismatch"):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(legacy=True))


def test_data_named_error_is_not_a_second_error_signal():
    def change(name, args, value, calls):
        if name == "get_stats":
            value["error"] = "observed data, not MCP failure"
    result = read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))
    assert result["data"]["error"] == "observed data, not MCP failure"


def test_canonical_error_has_a_structured_code_and_stays_an_error():
    def change(name, args, value, calls):
        if name == "get_stats":
            return 200, failure(calls.request, "agent_failure")
    with pytest.raises(AdvancedToolError, match="agent_failure"):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))


def test_settings_snapshot_keeps_the_single_complete_native_document_and_no_writes():
    native = Native()
    result = read_advanced(ENDPOINT, BUNDLE, "settings", {}, native)["data"]
    assert result["settings"]["schemaVersion"] == 2
    assert result["settings"]["noise"]["crypto"]["patterns"] == ["keep exact string"]
    assert result["settings"]["spoof"]["jb"]["paths"] == ["/fixture"]
    assert result["settings"]["logging"]["maxEntries"] == 2000
    assert [name for name, _ in native.calls] == ["get_process_identity", "get_app_settings", "get_process_identity"]
    assert all(not name.startswith("set_") for name, _ in native.calls)


@pytest.mark.parametrize("board", ["all", "general", "crypto", "file", "sys", "dump"])
def test_each_original_diagnostic_board_is_forwarded_exactly(board):
    native = Native()
    result = read_advanced(ENDPOINT, BUNDLE, "diagnostics", {"board": [board]}, native)
    assert result["data"]["board"] == board
    assert result["data"]["diag"] == "literal\n诊断\n"
    call = next(args for name, args in native.calls if name == "get_diag")
    assert call.get("board") == (None if board == "all" else board)


@pytest.mark.parametrize("section,query", [("process", {"tool": ["set_capture"]}),
                                          ("settings", {"board": ["sys"]}),
                                          ("diagnostics", {"board": ["sys", "crypto"]}),
                                          ("diagnostics", {"board": [""]}),
                                          ("diagnostics", {"board": ["unknown"]}),
                                          ("diagnostics", {"raw": ["1"]}),
                                          ("process", {"processGeneration": [""]}),
                                          ("settings", {"processGeneration": ["a", "b"]}),
                                          ("diagnostics", {"processGeneration": ["x" * 129]}),
                                          ("write", {})])
def test_invalid_surface_or_query_never_reaches_native(section, query):
    native = Native()
    with pytest.raises(AdvancedToolError) as error:
        read_advanced(ENDPOINT, BUNDLE, section, query, native)
    assert error.value.status in (400, 404) and native.calls == []


@pytest.mark.parametrize("section", ["process", "settings", "diagnostics"])
def test_explicit_process_generation_selects_the_requested_process_without_picking_first(section):
    native = Native()
    result = read_advanced(ENDPOINT, BUNDLE, section, {"processGeneration": ["generation-a"]}, native)
    assert result["source"]["processGeneration"] == "generation-a"
    assert native.calls[0][1] == {"bundleId": BUNDLE, "processGeneration": "generation-a"}
    assert all(args["processGeneration"] == "generation-a" for name, args in native.calls if name != "get_app_settings")


def test_ignored_explicit_generation_is_rejected_before_any_process_tool_read():
    native = Native()
    with pytest.raises(AdvancedToolError, match="process_changed") as error:
        read_advanced(ENDPOINT, BUNDLE, "process", {"processGeneration": ["different-generation"]}, native)
    assert error.value.status == 409
    assert len(native.calls) == 1


@pytest.mark.parametrize("code,expected", [("not_online", 404), ("stale_generation", 409), ("process_generation_required", 409), ("invalid_arguments", 400), ("too_large", 413), ("unknown_tool", 501)])
def test_real_errors_remain_errors_instead_of_becoming_empty_success(code, expected):
    def change(name, args, value, calls):
        if name == "get_stats":
            return 200, failure(calls.request, code)
    with pytest.raises(AdvancedToolError) as error:
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))
    assert error.value.error == code and error.value.status == expected


def test_nested_result_is_rejected_instead_of_being_unwrapped():
    def change(name, args, value, calls):
        if name == "get_stats":
            return 200, {"jsonrpc": "2.0", "id": len(calls), "result": {"isError": 1, "structuredContent": {
                "isError": True, "content": [{"type": "text", "text": "real failure"}],
                "structuredContent": {"error": "agent_failure"}}}}
    with pytest.raises(AdvancedToolError, match="device_protocol_mismatch"):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))


@pytest.mark.parametrize("bad", ["false", 2, None, [], 0, 1])
def test_malformed_domain_ok_flags_are_not_treated_as_success(bad):
    def change(name, args, value, calls):
        if name == "get_stats":
            return 200, {"protocol": "idh.device/1", "requestId": calls.request["requestId"], "ok": bad, "data": value}
    with pytest.raises(AdvancedToolError, match="invalid_device_response"):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))


@pytest.mark.parametrize("which", ["processGeneration", "pid", "bundleId"])
def test_end_identity_fence_rejects_generation_pid_or_bundle_change(which):
    def change(name, args, value, calls):
        if name == "get_process_identity" and len(calls) > 1:
            value[which] = 5252 if which == "pid" else "changed"
    with pytest.raises(AdvancedToolError, match="process_changed") as error:
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))
    assert error.value.status == 409


def test_stats_and_capture_snapshots_cannot_be_misattributed_to_selected_bundle():
    def wrong_stats(name, args, value, calls):
        if name == "get_stats":
            value["process"]["bundleId"] = "com.other.app"
    with pytest.raises(AdvancedToolError, match="process_changed"):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(wrong_stats))
    def wrong_capture(name, args, value, calls):
        if name == "get_app_settings":
            value["bundleId"] = "com.other.app"
    with pytest.raises(AdvancedToolError, match="app_settings_target_mismatch"):
        read_advanced(ENDPOINT, BUNDLE, "settings", {}, Native(wrong_capture))


@pytest.mark.parametrize("which", ["requestId", "protocol", "data"])
def test_malformed_transport_correlation_or_payload_is_rejected(which):
    def change(name, args, value, calls):
        if name == "get_stats":
            response = success(calls.request, value)
            response[which] = None
            return 200, response
    with pytest.raises(AdvancedToolError):
        read_advanced(ENDPOINT, BUNDLE, "process", {}, Native(change))


def test_real_panel_advanced_route_keeps_pinned_device_and_read_only_boundary(monkeypatch, tmp_path):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from queue import Queue
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen
    from idh import cli

    monkeypatch.setenv("IDH_CONFIG_PATH", str(tmp_path / "connections.json"))

    original_serve = ThreadingHTTPServer.serve_forever
    native_servers, calls = [], []

    def device(marker, pid):
        class Handler(BaseHTTPRequestHandler):
            def send(self, value):
                body = json.dumps(value).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                self.send(health(generation=marker, pid=pid))

            def do_POST(self):
                request = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                assert self.path == "/api/device"
                name, arguments = request["operation"], request["arguments"]
                if name == "capabilities.list":
                    self.send(success(request, catalogue(["get_process_identity"], ["get_stats", "get_diag"],
                        generation=marker, pid=pid, process="bundleId" in arguments)))
                    return
                calls.append((marker, name, arguments))
                identity = {"ok": True, "bundleId": BUNDLE, "processGeneration": marker, "pid": pid}
                if name == "get_process_identity":
                    value = identity
                elif name == "get_stats":
                    assert arguments["processGeneration"] == marker
                    value = {"process": {"bundleId": BUNDLE, "pid": pid, "processName": marker}}
                elif name == "get_diag":
                    value = {"ok": False, "error": "too_large"}
                else:
                    raise AssertionError(name)
                self.send(failure(request, value["error"]) if value.get("ok") is False else success(request, value))

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=original_serve, args=(server,), daemon=True).start()
        native_servers.append(server)
        return f"http://127.0.0.1:{server.server_port}"

    a, b = device("generation-a", 4242), device("generation-b", 5252)
    ready = Queue()

    def publish(server):
        ready.put(server)
        original_serve(server)

    monkeypatch.setattr(ThreadingHTTPServer, "serve_forever", publish)
    monkeypatch.setattr(connections, "usb_available", lambda *_: [])
    thread = threading.Thread(target=cli.main, args=([
        "--no-auto-update", "panel", "--endpoint", a, "--endpoint", b,
        "--no-saved", "--bind", "127.0.0.1:0"],), daemon=True)
    thread.start()
    panel = ready.get(timeout=5)
    base = f"http://127.0.0.1:{panel.server_port}"

    def read(path, target=None, body=None):
        headers = {"Origin": base, "Content-Type": "application/json"}
        if target is not None:
            headers["X-IDH-Device"] = target
        data = None if body is None else json.dumps(body).encode()
        with urlopen(Request(base + path, data=data, headers=headers), timeout=5) as response:
            return json.load(response)

    try:
        read("/api/devices", body={"action": "select", "id": b + "/api/device"})
        for target, expected in [(None, "generation-b"), (a + "/api/device", "generation-a")]:
            result = read(f"/api/apps/{BUNDLE}/advanced/process", target)
            assert result["data"]["process"]["processName"] == expected
            assert result["source"]["processGeneration"] == expected
            assert result["source"]["deviceId"] == (target or b + "/api/device")
        before = len(calls)
        for path, target, body, status in [
            (f"/api/apps/{BUNDLE}/advanced/process?tool=set_capture", a + "/api/device", None, 400),
            (f"/api/apps/{BUNDLE}/advanced/process", "http://127.0.0.1:9/api/device", None, 409),
            (f"/api/apps/{BUNDLE}/advanced/process", a + "/api/device", {"tool": "set_capture"}, 404),
            (f"/api/apps/{BUNDLE}/advanced/unknown", a + "/api/device", None, 404),
        ]:
            with pytest.raises(HTTPError) as error:
                read(path, target, body)
            assert error.value.code == status
            assert len(calls) == before
        with pytest.raises(HTTPError) as error:
            read(f"/api/apps/{BUNDLE}/advanced/diagnostics", a + "/api/device")
        assert error.value.code == 413
        assert json.loads(error.value.read())["error"] == "too_large"
        assert all(not name.startswith("set_") for _, name, _ in calls)
        assert not (tmp_path / "connections.json").exists()
    finally:
        panel.shutdown()
        panel.server_close()
        thread.join(timeout=5)
        for server in native_servers:
            server.shutdown()
            server.server_close()
