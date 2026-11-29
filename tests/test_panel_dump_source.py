from __future__ import annotations
from idh import connections, panel_resources

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
from urllib.error import HTTPError
from urllib.parse import parse_qs, unquote, urlencode, urlsplit
from urllib.request import Request, urlopen

import pytest

from idh import cli
from idh.contract import DEVICE_PRODUCT_CONTRACT

BUNDLE = "com.example.fixture"


@pytest.fixture
def context(monkeypatch, tmp_path):
    original = ThreadingHTTPServer.serve_forever
    servers, fixtures = [], {}

    def phone(marker, generation, pid):
        state = {"marker": marker, "generation": generation, "pid": pid,
                 "receipt_generation": [generation], "receipt_pid": [str(pid)],
                 "status": 200, "binary_error": False, "calls": [], "hold": None, "entered": threading.Event(),
                 "apps": [{"bundleId": BUNDLE, "processGeneration": generation, "pid": pid}],
                 "binary_payload": None, "json_payload": None, "expected_path": None,
                 "download_dispositions": []}
        fixtures[marker] = state

        class Native(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/health":
                    self.send_json(200, {"ok": True, "service": "idhjd", "productContract": DEVICE_PRODUCT_CONTRACT,
                        "apps": state["apps"]})
                elif "/tools/" in self.path:
                    self.dump_reply()
                else:
                    assert self.path.endswith("/icon")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Length", "4")
                    self.end_headers()
                    self.wfile.write(b"file")

            def do_POST(self):
                assert urlsplit(self.path).path == f"/api/apps/{BUNDLE}/tools/dump"
                assert self.rfile.read(int(self.headers["Content-Length"])) == b"{}"
                self.dump_reply()

            def send_json(self, code, value):
                payload = json.dumps(value).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def dump_reply(self):
                state["calls"].append(self.path)
                state["entered"].set()
                if state["hold"] is not None:
                    assert state["hold"].wait(3)
                suffix = urlsplit(self.path).path.rsplit("/", 1)[-1]
                binary = suffix in {"download", "image"}
                code = state["status"]
                # The actual Agent uses stringByRemovingPercentEncoding only:
                # '+' is a literal path character, never a space.
                paths = [unquote(pair.partition("=")[2]) for pair in urlsplit(self.path).query.split("&")
                         if pair.partition("=")[0] == "path"]
                if state["expected_path"] is not None and paths != [state["expected_path"]]:
                    code = 404
                value = {"ok": code == 200, "marker": marker, "started": suffix == "dump"}
                if paths:
                    value["path"] = paths[0]
                if code != 200:
                    value["error"] = "not_online"
                binary_body = binary and (code == 200 or state["binary_error"])
                if state["json_payload"] is not None:
                    value = state["json_payload"]
                payload = ((state["binary_payload"] if state["binary_payload"] is not None else
                            (marker + "-SECRET-ARTIFACT").encode()) if binary_body else json.dumps(value).encode())
                self.send_response(code)
                self.send_header("Content-Type", "application/octet-stream" if binary_body else "application/json")
                self.send_header("Content-Length", str(len(payload)))
                for receipt in state["receipt_generation"]:
                    self.send_header("X-IDH-Process-Generation", receipt)
                for receipt in state["receipt_pid"]:
                    self.send_header("X-IDH-Process-Pid", receipt)
                for disposition in state["download_dispositions"]:
                    self.send_header("Content-Disposition", disposition)
                self.send_header("Set-Cookie", "not-forwarded=yes")
                self.send_header("X-Untrusted-Upstream", "not-forwarded")
                self.end_headers()
                try:
                    self.wfile.write(payload)
                except OSError:
                    pass

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Native)
        threading.Thread(target=original, args=(server,), kwargs={"poll_interval": 0.01}, daemon=True).start()
        servers.append(server)
        state["address"] = f"http://127.0.0.1:{server.server_port}"
        state["id"] = state["address"] + "/api/device"  # Opaque persisted identity, not a request destination.
        return state

    a, b = phone("a", "generation-a", 101), phone("b", "generation-b", 202)
    ready = Queue()
    def publish(server):
        ready.put(server)
        original(server, poll_interval=0.01)
    monkeypatch.setattr(ThreadingHTTPServer, "serve_forever", publish)
    monkeypatch.setattr(connections, "usb_available", lambda *_: [])
    monkeypatch.setenv("IDH_CONFIG_PATH", str(tmp_path / "connections.json"))
    worker = threading.Thread(target=cli.main, args=(["--no-auto-update", "panel", "--endpoint", a["address"],
        "--endpoint", b["address"], "--no-saved", "--bind", "127.0.0.1:0"],), daemon=True)
    worker.start()
    panel = ready.get(timeout=5)
    base = f"http://127.0.0.1:{panel.server_port}"

    def request(path, state=a, *, body=None):
        headers = {"X-IDH-Device": state["id"]}
        if body is not None:
            headers.update({"Content-Type": "application/json", "Origin": base})
        target = Request(base + path, data=body, headers=headers)
        try:
            with urlopen(target, timeout=5) as response:
                return response.status, response.read(), response.headers
        except HTTPError as error:
            return error.code, error.read(), error.headers
    try:
        yield a, b, request
    finally:
        for state in fixtures.values():
            if state["hold"] is not None:
                state["hold"].set()
        panel.shutdown()
        panel.server_close()
        worker.join(timeout=5)
        for server in servers:
            server.shutdown()
            server.server_close()


@pytest.mark.parametrize("suffix,post", [("status", False), ("images", False), ("", True),
                                        ("download", False), ("image", False)])
def test_every_dump_surface_preserves_actual_unique_source_headers(context, suffix, post):
    a, b, request = context
    query = {"processGeneration": a["generation"]}
    if post:
        query["mode"] = "bin"
    if suffix == "download":
        query["kind"] = "bin"
    if suffix == "image":
        query["name"] = "app.dylib"
    path = f"/api/apps/{BUNDLE}/tools/dump" + ("/" + suffix if suffix else "") + "?" + urlencode(query)
    code, body, headers = request(path, body=b"{}" if post else None)
    assert code == 200, body
    assert headers.get_all("X-IDH-Process-Generation") == [a["generation"]]
    assert headers.get_all("X-IDH-Process-Pid") == [str(a["pid"])]
    assert headers.get("Set-Cookie") is None and headers.get("X-Untrusted-Upstream") is None
    assert parse_qs(urlsplit(a["calls"][-1]).query)["processGeneration"] == [a["generation"]]
    assert not b["calls"]


@pytest.mark.parametrize("suffix", ["status", "download"])
@pytest.mark.parametrize("field,values", [("receipt_generation", []), ("receipt_pid", []),
    ("receipt_generation", ["generation-b"]), ("receipt_generation", ["generation-a", "generation-a"]),
    ("receipt_pid", ["202"]), ("receipt_pid", ["0"]), ("receipt_pid", ["-1"]),
    ("receipt_pid", ["101.0"]), ("receipt_pid", ["2147483648"]), ("receipt_pid", ["101", "101"])])
def test_bad_or_missing_source_receipts_never_forward_download_body(context, field, values, suffix):
    a, _, request = context
    a[field] = values
    code, body, headers = request(f"/api/apps/{BUNDLE}/tools/dump/{suffix}?kind=bin&processGeneration=generation-a")
    assert code == 409
    assert b"SECRET-ARTIFACT" not in body and "marker" not in json.loads(body)
    assert headers.get("X-IDH-Process-Generation") is None
    assert headers.get("Content-Type").startswith("application/json")


@pytest.mark.parametrize("query", ["", "?processGeneration=", "?processGeneration=old-generation",
                                 "?processGeneration=generation-a&processGeneration=generation-a"])
def test_missing_ambiguous_or_stale_requested_generation_is_rejected_before_dump_request(context, query):
    a, _, request = context
    code, body, _ = request(f"/api/apps/{BUNDLE}/tools/dump/status" + query)
    assert code == 409 and not a["calls"]


def test_upstream_domain_errors_and_other_blob_behavior_stay_intact(context):
    a, _, request = context
    a["status"] = 404
    code, body, _ = request(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a")
    assert code == 404 and json.loads(body)["error"] == "not_online"
    code, body, headers = request(f"/api/apps/{BUNDLE}/icon")
    assert code == 200 and body == b"file" and headers.get_content_type() == "image/png"


def test_binary_error_body_is_not_forwarded_as_an_artifact_or_error_json(context):
    a, _, request = context
    a["status"], a["binary_error"] = 404, True
    code, body, headers = request(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a")
    assert code == 502 and b"SECRET-ARTIFACT" not in body
    assert json.loads(body)["error"] == "process_tools_failed"
    assert headers.get("X-IDH-Process-Generation") is None


def test_source_validation_precedes_reading_body_and_only_actual_whitelisted_headers_survive(monkeypatch):
    from email.message import Message
    from idh import process_transport
    from idh.device_api import DeviceError
    from idh.models import AppEndpoint
    calls, reads = [], []
    class Response:
        status = 200
        headers = Message()
        headers["Content-Type"] = "application/octet-stream"
        headers["x-IDH-Process-Generation"] = "wrong-generation"
        headers["X-IDH-process-pid"] = "101"
        headers["Set-Cookie"] = "do-not-forward"
        def read(self):
            reads.append(True)
            return b"actual-body"
        def getheaders(self):
            return list(self.headers.items())
    response = Response()
    class Connection:
        def __init__(self, host, port, *, timeout):
            calls.append(timeout)
        def request(self, *args, **kwargs):
            pass
        def getresponse(self):
            return response
        def close(self):
            pass
    monkeypatch.setattr(process_transport, "HTTPConnection", Connection)
    endpoint = AppEndpoint.from_url("http://127.0.0.1:18001")
    path = f"/api/apps/{BUNDLE}/tools/dump/download?processGeneration=generation-a"
    with pytest.raises(DeviceError) as error:
        process_transport.request_process_resource(endpoint, path, generation="generation-a", pid=101, binary=True)
    assert error.value.code == "process_source_mismatch" and not reads
    response.headers.replace_header("x-IDH-Process-Generation", "generation-a")
    result = process_transport.request_process_resource(endpoint, path, generation="generation-a", pid=101, binary=True)
    assert result.body == b"actual-body" and reads == [True]
    assert result.source_headers == (("x-IDH-Process-Generation", "generation-a"), ("X-IDH-process-pid", "101"))
    assert calls == [30, 30]


def test_request_is_pinned_to_a_even_when_another_window_selects_b_during_download(context):
    a, b, request = context
    a["hold"] = threading.Event()
    result = Queue()
    worker = threading.Thread(target=lambda: result.put(request(
        f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a")), daemon=True)
    worker.start()
    assert a["entered"].wait(3)
    code, _, _ = request("/api/devices", body=json.dumps({"action": "select", "id": b["id"]}).encode())
    assert code == 200
    a["hold"].set()
    code, body, headers = result.get(timeout=3)
    assert code == 200 and body == b"a-SECRET-ARTIFACT"
    assert headers.get("X-IDH-Process-Generation") == "generation-a"
    assert not b["calls"]
    worker.join(timeout=3)


def test_start_receipt_mismatch_is_not_reported_as_a_successful_task(context):
    a, _, request = context
    a["receipt_pid"] = ["202"]
    code, body, headers = request(f"/api/apps/{BUNDLE}/tools/dump?mode=bin&processGeneration=generation-a", body=b"{}")
    assert code == 409 and "started" not in json.loads(body)
    assert headers.get("X-IDH-Process-Pid") is None
