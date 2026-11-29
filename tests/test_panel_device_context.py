from __future__ import annotations
from idh import connections, panel_resources

from idh.contract import DEVICE_PRODUCT_CONTRACT
import http.client
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import pytest
from idh import cli as cli_module
from idh.cli import main
from domain_fixture import catalogue, success


def test_registered_request_target_survives_other_window_selection(monkeypatch: pytest.MonkeyPatch):
    posts = {"a": [], "b": []}
    servers = []
    original_serve = ThreadingHTTPServer.serve_forever
    def device(marker):
        class Handler(BaseHTTPRequestHandler):
            def send(self, data, kind="application/json"):
                body = data if isinstance(data, bytes) else json.dumps(data).encode()
                self.send_response(200); self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                if "/tools/" in self.path:
                    self.send_header("X-IDH-Process-Generation", marker + "-generation")
                    self.send_header("X-IDH-Process-Pid", "101" if marker == "a" else "202")
                self.end_headers(); self.wfile.write(body)
            def do_GET(self):
                if self.path == "/health": self.send({"ok": True, "service": "idhjd", "productContract": DEVICE_PRODUCT_CONTRACT, "apps": [{"bundleId": "com.example.fixture", "processGeneration": marker + "-generation", "pid": 101 if marker == "a" else 202}]})
                elif self.path.startswith("/api/apps/com.example.fixture/tools/files/download"):
                    assert self.path == "/api/apps/com.example.fixture/tools/files/download?path=a%20%26%20b.txt&processGeneration=" + marker + "-generation"
                    self.send(marker.encode(), "application/octet-stream")
                else: self.send({"ok": True, "marker": marker, "scope": []})
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                assert self.path == "/api/device" and body["protocol"] == "idh.device/1"
                if body["operation"] == "capabilities.list":
                    self.send(success(body, catalogue(["list_installed_apps", "get_session_settings", "set_injection_scope"])))
                else:
                    if body["operation"] == "set_injection_scope": posts[marker].append((self.path, body))
                    self.send(success(body, {"ok": True, "marker": marker}))
            def log_message(self, *_): pass
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=original_serve, args=(server,), daemon=True).start(); servers.append(server)
        return f"http://127.0.0.1:{server.server_port}"
    a, b = device("a"), device("b")
    panel_queue = Queue()
    def publish(server): panel_queue.put(server); original_serve(server)
    monkeypatch.setattr(ThreadingHTTPServer, "serve_forever", publish)
    thread = threading.Thread(target=main, args=(["--no-auto-update", "panel", "--endpoint", a, "--endpoint", b, "--no-saved", "--bind", "127.0.0.1:0"],), daemon=True)
    thread.start(); panel = panel_queue.get(timeout=5); base = f"http://127.0.0.1:{panel.server_port}"
    def forbidden_saved(*_args, **_kwargs):
        raise AssertionError("--no-saved selected a saved-profile path")
    monkeypatch.setattr(connections, "load_saved_endpoints", forbidden_saved)
    monkeypatch.setattr(connections, "save_selected", forbidden_saved)
    def read(path, target=None, body=None):
        headers = {"Origin": base, "Content-Type": "application/json"}
        if target is not None: headers["X-IDH-Device"] = target
        with urlopen(Request(base + path, headers=headers, data=json.dumps(body).encode() if body is not None else None), timeout=3) as response:
            return json.load(response)
    try:
        devices = read("/api/devices")["devices"]
        ida = next(d["id"] for d in devices if d["address"] == a)
        idb = next(d["id"] for d in devices if d["address"] == b)
        read("/api/devices", body={"action": "select", "id": idb})
        with urlopen(base + "/", timeout=3) as response:
            html = response.read().decode()
        assert f'name="idh-device-endpoint" content="{idb}"' in html
        assert read("/api/apps")["marker"] == "b"  # Legacy caller still follows the default.
        assert read("/api/apps", ida)["marker"] == "a"
        assert read("/api/session-settings", ida)["marker"] == "a"
        assert read("/api/injection-scope", ida, {"add": ["com.example.fixture"], "remove": []})["marker"] == "a"
        assert len(posts["a"]) == 1 and posts["b"] == []
        path = "/api/apps/com.example.fixture/tools/files/download?" + urlencode({"path": "a & b.txt", "__idhDevice": ida})
        with urlopen(base + path, timeout=3) as response: assert response.read() == b"a"
        for path, target, code in [
            ("/api/apps", "http://127.0.0.1:9/api/device", 409),
            ("/api/apps?" + urlencode({"__idhDevice": idb}), ida, 409),
            ("/api/apps?" + urlencode([("__idhDevice", ida), ("__idhDevice", ida)]), None, 400),
            ("/api/apps", "", 400),
        ]:
            with pytest.raises(HTTPError) as error: read(path, target)
            assert error.value.code == code
        with pytest.raises(HTTPError) as error:
            read("/api/injection-scope", "http://127.0.0.1:9/api/device", {"remove": ["com.example.fixture"]})
        assert error.value.code == 409 and len(posts["a"]) == 1 and posts["b"] == []
        conn = http.client.HTTPConnection("127.0.0.1", panel.server_port)
        conn.putrequest("GET", "/api/apps"); conn.putheader("X-IDH-Device", ida); conn.putheader("X-IDH-Device", idb); conn.endheaders()
        response = conn.getresponse(); assert response.status == 400; response.read(); conn.close()
    finally:
        panel.shutdown(); panel.server_close(); thread.join(timeout=5)
        for server in servers: server.shutdown(); server.server_close()


@pytest.mark.parametrize('damaged',[b'not-json',b'{"version":1,"endpoints":[]}'])
def test_saved_profile_read_error_is_typed_http_not_disconnect(monkeypatch,tmp_path,damaged):
    from idh.models import AppEndpoint
    profile=tmp_path/'connections.json';profile.write_text('{"version":2,"endpoints":[]}')
    for key,name in [('IDH_CONFIG_PATH','connections.json'),('IDH_SETTINGS_PATH','settings.json'),('IDH_ARTIFACT_DIR','artifacts'),('XDG_CONFIG_HOME','xdg')]:
        monkeypatch.setenv(key,str(tmp_path/name))
    endpoint=AppEndpoint.from_url('http://127.0.0.1:58083').with_kind('device')
    monkeypatch.setattr(connections, "probe_endpoint",lambda e,**_:e.with_kind('device').with_properties({'status':'online'}))
    monkeypatch.setattr(connections, "usb_available",lambda _:[])
    monkeypatch.setattr(panel_resources, "request_panel_json",lambda *_a,**_k:(200,{'ok':True,'service':'idhjd','productContract':DEVICE_PRODUCT_CONTRACT,'apps':[]}))
    original=ThreadingHTTPServer.serve_forever;ready=Queue()
    def publish(server):ready.put(server);original(server)
    monkeypatch.setattr(ThreadingHTTPServer,'serve_forever',publish)
    thread=threading.Thread(target=main,args=(["--no-auto-update","panel","--endpoint",endpoint.base_url,"--bind","127.0.0.1:0"],),daemon=True);thread.start()
    panel=ready.get(timeout=5);base=f'http://127.0.0.1:{panel.server_port}';profile.write_bytes(damaged)
    try:
        requests=[Request(base+'/api/devices',data=json.dumps({'action':'select','id':endpoint.connection_id}).encode(),headers={'Content-Type':'application/json','Origin':base}),
                  Request(base+'/api/apps',headers={'X-IDH-Device':endpoint.connection_id}),Request(base+'/api/devices')]
        for request in requests:
            with pytest.raises(HTTPError) as error:urlopen(request,timeout=3)
            assert error.value.code==409
            assert json.loads(error.value.read())['error']=='saved_configuration_unavailable'
            assert profile.read_bytes()==damaged
    finally:panel.shutdown();panel.server_close();thread.join(timeout=5)
