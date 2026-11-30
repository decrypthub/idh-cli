from __future__ import annotations
from idh import connections, panel_resources

from idh.contract import DEVICE_PRODUCT_CONTRACT
import hashlib
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from queue import Queue
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import pytest
from idh import cli, config
from idh.device_identity import connection_label, panel_device_record
from idh.models import AppEndpoint


def endpoint(port=10148, **props):
    return AppEndpoint.from_url(f"127.0.0.1:{port}").with_kind("device").with_properties(props)


def test_usb_identity_is_transport_independent_but_not_guessed_for_manual_routes():
    a = endpoint(10148, transport="usb", usb_udid="00008030-00112233AABBCCDD")
    b = endpoint(19401, transport="usb", usb_udid="00008030-00112233aabbccdd")
    ra, rb = panel_device_record(a, a.connection_id), panel_device_record(b, b.connection_id)
    assert ra["preferenceKey"] == rb["preferenceKey"]
    assert ra["preferenceKey"] == "usb:" + hashlib.sha256(b.properties["usb_udid"].encode()).hexdigest()
    assert ra["id"] != rb["id"] and ra["identitySource"] == "usb"
    assert a.properties["usb_udid"] not in json.dumps(ra)
    other = panel_device_record(endpoint(10148, transport="usb", usb_udid="00008030-00112233EEEEFFFF"), "")
    assert other["preferenceKey"] != ra["preferenceKey"]
    manual = panel_device_record(endpoint(10148, display_name="我的 iPhone"), "")
    assert manual["displayName"] == "我的 iPhone"
    assert manual["identitySource"] == "connection" and manual["preferenceKey"] == manual["id"]
    assert "未确认" in manual["identityHint"]


@pytest.mark.parametrize("value", [None, True, 3, "x"*65, "name\nother", "name\u202eother", "\tname", "\ud800"])
def test_invalid_names_are_rejected(value):
    with pytest.raises(ValueError): connection_label(value)


def test_names_persist_offline_and_survive_selection_usb_move_and_clear(tmp_path):
    path = tmp_path / "connections.json"
    a = endpoint(10148, transport="usb", usb_udid="00008030-00112233AABBCCDD")
    b = endpoint(10192)
    config.save_endpoint(a, path); config.save_endpoint(b, path); config.save_selected(b.connection_id, path)
    assert config.rename_endpoint(a.connection_id, "  我的 iPhone 11  ", path)
    loaded = config.load_saved_endpoints(path)
    renamed = next(e for e in loaded if e.connection_id == a.connection_id)
    assert renamed.properties["display_name"] == "我的 iPhone 11"
    assert panel_device_record(renamed, b.connection_id)["displayName"] == "我的 iPhone 11"
    assert panel_device_record(renamed, b.connection_id)["online"] is False
    config.save_selected(a.connection_id, path)
    moved = endpoint(19901, transport="usb", usb_udid=a.properties["usb_udid"])
    assert config.replace_endpoint(a.connection_id, moved, path)
    entry = next(e for e in config.load_saved_endpoints(path) if e.connection_id == moved.connection_id)
    assert entry.properties["display_name"] == "我的 iPhone 11"
    assert config.load_selected(path) == moved.connection_id
    before = path.read_bytes()
    with pytest.raises(ValueError): config.rename_endpoint(moved.connection_id, "bad\nname", path)
    assert path.read_bytes() == before
    assert config.rename_endpoint(moved.connection_id, "", path)
    assert "display_name" not in next(e for e in config.load_saved_endpoints(path) if e.connection_id == moved.connection_id).properties
    assert config.load_selected(path) == moved.connection_id
    assert not config.rename_endpoint("127.0.0.1:9", "other", path)


def test_rename_write_failure_preserves_original(tmp_path, monkeypatch):
    path = tmp_path / "connections.json"; e = endpoint(); config.save_endpoint(e, path); before = path.read_bytes()
    def fail(*_args, **_kwargs): raise OSError("read-only fixture")
    monkeypatch.setattr(config.os, "replace", fail)
    with pytest.raises(OSError): config.rename_endpoint(e.connection_id, "new", path)
    assert path.read_bytes() == before


def test_real_panel_rename_is_local_validated_and_safe_for_two_windows(tmp_path, monkeypatch):
    monkeypatch.setenv("IDH_CONFIG_PATH", str(tmp_path / "connections.json"))
    a, b = endpoint(10148), endpoint(10192)
    config.save_endpoint(a); config.save_endpoint(b); config.save_selected(a.connection_id)
    monkeypatch.setattr(connections, "resolve_endpoint", lambda e: e)
    monkeypatch.setattr(connections, "probe_endpoint", lambda e, **kw: e.with_kind("device").with_properties({"status":"online"}))
    monkeypatch.setattr(connections, "usb_available", lambda _: [])
    requests=[]
    def request(e,path,**kwargs):
        requests.append((e.connection_id,path));return 200,{"ok":True,"service":"idhjd", "productContract": DEVICE_PRODUCT_CONTRACT,"apps":[]}
    monkeypatch.setattr(panel_resources, "request_panel_json",request)
    original=ThreadingHTTPServer.serve_forever; queue=Queue()
    def serve(server): queue.put(server);original(server)
    monkeypatch.setattr(ThreadingHTTPServer,"serve_forever",serve)
    worker=threading.Thread(target=cli.main,args=(["--no-auto-update","panel","--bind","127.0.0.1:0"],),daemon=True);worker.start()
    server=queue.get(timeout=5);base=f"http://127.0.0.1:{server.server_port}"
    def post(body,origin=True):
        headers={"Content-Type":"application/json"}
        if origin:headers["Origin"]=base
        with urlopen(Request(base+"/api/devices",headers=headers,data=json.dumps(body).encode()),timeout=5) as r:return json.load(r)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(lambda x:post({"action":"rename","id":x[0],"name":x[1]}),[(a.connection_id,"我的 iPhone 11"),(b.connection_id,"我的 iPhone X")]))
        names={e.connection_id:e.properties.get("display_name") for e in config.load_saved_endpoints()}
        assert names=={a.connection_id:"我的 iPhone 11",b.connection_id:"我的 iPhone X"}
        assert config.load_selected()==a.connection_id
        assert all(p=="/health" for _,p in requests) # no phone write/restart is sent by naming.
        for body,code in [({"action":"rename","id":a.connection_id,"name":"bad\nlabel"},400),({"action":"rename","id":"http://127.0.0.1:9/api/mcp","name":"x"},404),({"action":"rename","id":a.connection_id,"name":"x","other":1},400)]:
            with pytest.raises(HTTPError) as exc:post(body)
            assert exc.value.code==code
        with pytest.raises(HTTPError) as exc:post({"action":"rename","id":a.connection_id,"name":"x"},False)
        assert exc.value.code==403
        def fail(*a,**kw):raise OSError("readonly")
        monkeypatch.setattr(connections, "rename_endpoint",fail)
        with pytest.raises(HTTPError) as exc:post({"action":"rename","id":a.connection_id,"name":"x"})
        assert exc.value.code==500 and json.load(exc.value)["error"]=="connection_save_failed"
    finally:
        server.shutdown();server.server_close();worker.join(timeout=5)


def test_registered_manual_connection_is_named_in_one_atomic_write(tmp_path, monkeypatch):
    path=tmp_path/"connections.json";entry=endpoint()
    calls=[];original=config._write_endpoints
    def write(*a,**kw):calls.append(1);return original(*a,**kw)
    monkeypatch.setattr(config,"_write_endpoints",write)
    assert config.rename_endpoint(entry.connection_id,"手动连接",path,registered=entry)
    assert len(calls)==1 and config.load_saved_endpoints(path)[0].properties["display_name"]=="手动连接"
    before=path.read_bytes()
    assert not config.rename_endpoint("127.0.0.1:9","bad",path,registered=entry)
    assert path.read_bytes()==before
