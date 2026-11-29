from idh import connections, panel_resources
"""Known-USB ownership, no inferred task/file relationship, actual HTTP adapter."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from idh import cli, device_api, process_transport, http_mcp
from idh import panel_resources
from idh.artifact_store import ArtifactStore
from idh.device_api import DeviceError
from idh.device_identity import panel_device_record
from idh.models import AppEndpoint
from idh.process_transport import ProcessReply
from test_panel_dump_source import context, BUNDLE

UDID_A = "00000000-0000-0000-0000-0000000000AA"
UDID_B = "00000000-0000-0000-0000-0000000000BB"


def endpoint(port, udid=None):
    e = AppEndpoint.from_url(f"http://127.0.0.1:{port}").with_kind("device")
    return e.with_properties({"transport": "usb", "usb_udid": udid}) if udid else e


def source(e):
    return {"deviceId": e.connection_id, "ownershipKey": panel_device_record(e, "")["preferenceKey"],
            "bundleId": BUNDLE, "processGeneration": "generation-a", "pid": 101}


def reply(s, value, code=200):
    raw = value if isinstance(value, bytes) else json.dumps(value).encode()
    return ProcessReply(code, raw, "application/octet-stream" if isinstance(value, bytes) else "application/json",
        (("X-IDH-Process-Generation", s["processGeneration"]), ("X-IDH-Process-Pid", str(s["pid"]))))


def snapshot(store, s): return store.snapshot(s["ownershipKey"], s["bundleId"])
def download(store, item, s): return store.download(item["id"], s["ownershipKey"], s["bundleId"])


def test_known_usb_moves_ports_but_history_and_download_keep_actual_original_source(tmp_path):
    old, moved = source(endpoint(53121, UDID_A)), source(endpoint(53122, UDID_A))
    store = ArtifactStore(tmp_path); raw = b"original-usb-A\0\xff"
    store.record_bytes(old, "image", "Demo", reply(old, raw))
    record = snapshot(store, moved)["artifacts"][0]
    assert old["deviceId"] != moved["deviceId"] and old["ownershipKey"] == moved["ownershipKey"]
    assert record["source"] == old and record["taskId"] is None
    item, received = download(store, record, moved)
    assert received == raw and item["source"] == old
    assert item["receipt"]["headers"] == [[k, v] for k, v in reply(old, raw).source_headers]


def test_other_known_usb_reusing_old_connection_never_gets_first_owners_history_or_bytes(tmp_path):
    a, b = source(endpoint(53121, UDID_A)), source(endpoint(53121, UDID_B))
    store = ArtifactStore(tmp_path); store.record_bytes(a, "bin", "bin", reply(a, b"private-A"))
    item = snapshot(store, a)["artifacts"][0]
    assert a["deviceId"] == b["deviceId"] and a["ownershipKey"] != b["ownershipKey"]
    assert not snapshot(store, b)["tasks"] and not snapshot(store, b)["artifacts"]
    with pytest.raises(DeviceError) as error: download(store, item, b)
    assert error.value.code == "artifact_not_found"


def test_lan_different_connection_is_not_inferred_as_same_physical_device(tmp_path):
    a, moved = source(endpoint(53121)), source(endpoint(53122))
    fake_usb = endpoint(53122).with_properties({"transport": "lan", "usb_udid": UDID_A})
    assert panel_device_record(fake_usb, "")["preferenceKey"] == fake_usb.connection_id
    store = ArtifactStore(tmp_path); store.record_bytes(a, "bin", "bin", reply(a, b"LAN-A"))
    assert a["ownershipKey"] == a["deviceId"] and moved["ownershipKey"] != a["ownershipKey"]
    assert not snapshot(store, moved)["artifacts"]


def test_success_then_failed_new_request_does_not_claim_old_file_belongs_to_either_task(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    first = store.begin(s, "bin"); store.start_reply(first, reply(s, {"started": True}))
    store.observe_status(s, reply(s, {"state": "done", "mode": "bin", "binReady": True, "binName": "Old.bin"}))
    second = store.begin(s, "bin"); store.start_reply(second, reply(s, {"error": "request_rejected"}, 409))
    panel_resources.observe_dump_reply(store, s, f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin", reply(s, b"old-successful-bin"))
    state = snapshot(store, s)
    assert len(state["tasks"]) == 2 and state["tasks"][0]["id"] == second and state["tasks"][0]["state"] == "failed"
    assert all(not task["artifacts"] for task in state["tasks"])
    assert len(state["artifacts"]) == 1 and state["artifacts"][0]["taskId"] is None
    assert state["artifacts"][0]["taskCorrelation"] == "not-provided-by-device"
    assert download(store, state["artifacts"][0], s)[1] == b"old-successful-bin"


def test_download_without_any_start_or_status_is_only_a_verified_file_not_a_task(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    store.record_bytes(s, "image", "Demo", reply(s, b"actual-image"))
    state = snapshot(store, s)
    assert state["tasks"] == [] and len(state["artifacts"]) == 1
    assert state["artifacts"][0]["taskId"] is None


def test_same_sha_cross_entry_and_same_usb_new_port_deduplicate_file_without_guessing_task(tmp_path):
    old, moved = source(endpoint(53121, UDID_A)), source(endpoint(53122, UDID_A))
    store = ArtifactStore(tmp_path)
    store.record_bytes(old, "bin", "bin", reply(old, b"same-bytes"))
    original = snapshot(store, old)["artifacts"][0]
    task = store.begin(old, "bin"); store.start_reply(task, reply(old, {"error": "rejected"}, 409))
    panel_resources.observe_dump_reply(store, moved, f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin", reply(moved, b"same-bytes"))
    state = snapshot(store, moved); item = state["artifacts"][0]
    assert len(state["artifacts"]) == 1 and item["id"] == original["id"] and item["source"] == old
    assert item["downloadCount"] == 2 and item["taskId"] is None
    assert state["tasks"][0]["state"] == "failed" and not state["tasks"][0]["artifacts"]


def test_parallel_cross_entry_identical_sha_has_one_file_and_no_task_association(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    task = store.begin(s, "bin"); store.start_reply(task, reply(s, {"started": True}))
    def record(i):
        worker = ArtifactStore(tmp_path)
        if i % 2: worker.record_bytes(s, "bin", "bin", reply(s, b"identical"))
        else: panel_resources.observe_dump_reply(worker, s, f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin", reply(s, b"identical"))
    with ThreadPoolExecutor(max_workers=4) as pool: list(pool.map(record, range(16)))
    state = snapshot(store, s)
    assert len(state["artifacts"]) == 1 and state["artifacts"][0]["downloadCount"] == 16
    assert state["artifacts"][0]["taskId"] is None and not state["tasks"][0]["artifacts"]
    assert len(list(store.cache.glob("*.blob"))) == 1


def test_separate_cli_processes_share_os_lock_and_one_uncorrelated_file(tmp_path):
    s = source(endpoint(53121, UDID_A))
    child = '''import json,sys
from pathlib import Path
from idh.artifact_store import ArtifactStore
from idh import panel_resources
from idh.process_transport import ProcessReply
s=json.loads(sys.argv[2]);store=ArtifactStore(Path(sys.argv[1]))
reply=ProcessReply(200,b'parallel-process-bytes','application/octet-stream',(('X-IDH-Process-Generation',s['processGeneration']),('X-IDH-Process-Pid',str(s['pid']))))
for i in range(4):
 if i%2:store.record_bytes(s,'bin','bin',reply)
 else:panel_resources.observe_dump_reply(store,s,'/api/apps/'+s['bundleId']+'/tools/dump/download?kind=bin',reply)
print('OK:4')
'''
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src"), "PYTHONDONTWRITEBYTECODE": "1"}
    processes = [subprocess.Popen([sys.executable, "-c", child, str(tmp_path), json.dumps(s)], env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(4)]
    for process in processes:
        out, error = process.communicate(timeout=20)
        assert process.returncode == 0 and out.strip() == b"OK:4", error
    state = snapshot(ArtifactStore(tmp_path), s)
    assert not state["tasks"] and len(state["artifacts"]) == 1
    assert state["artifacts"][0]["downloadCount"] == 16 and state["artifacts"][0]["taskId"] is None


def test_guessed_task_association_is_rejected_not_migrated(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    task = store.begin(s, "bin"); store.record_bytes(s, "bin", "bin", reply(s, b"current-cached-bytes"))
    data = json.loads(store.index.read_bytes()); data["artifacts"][0]["taskId"] = task
    store.index.write_text(json.dumps(data), encoding="utf-8"); original = store.index.read_bytes()
    cached = {p.name:p.read_bytes() for p in store.cache.glob("*.blob")}
    with pytest.raises(DeviceError) as error: snapshot(store, s)
    assert error.value.code == "artifact_index_corrupt"
    assert store.index.read_bytes() == original
    assert {p.name:p.read_bytes() for p in store.cache.glob("*.blob")} == cached


def test_repeat_actual_bytes_can_restore_missing_pc_copy_without_guessing_task(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    store.record_bytes(s, "bin", "bin", reply(s, b"actual-repeat"))
    item = snapshot(store, s)["artifacts"][0]; (store.cache / item["cacheFile"]).unlink()
    with pytest.raises(DeviceError): download(store, item, s)
    store.record_bytes(s, "bin", "bin", reply(s, b"actual-repeat"))
    state = snapshot(store, s); restored = state["artifacts"][0]
    assert restored["id"] == item["id"] and restored["taskId"] is None and restored["downloadCount"] == 2
    assert not state["tasks"] and download(store, restored, s)[1] == b"actual-repeat"


def test_unsupported_file_receipt_task_is_rejected_without_overwriting_index(tmp_path):
    s = source(endpoint(53121, UDID_A)); store = ArtifactStore(tmp_path)
    store.begin(s, "bin"); store.record_bytes(s, "bin", "bin", reply(s, b"actual"))
    data = json.loads(store.index.read_bytes()); data["tasks"][0].update(evidence="device-file-receipt", state="done")
    store.index.write_text(json.dumps(data), encoding="utf-8"); original = store.index.read_bytes()
    with pytest.raises(DeviceError) as error: snapshot(store, s)
    assert error.value.code == "artifact_index_corrupt" and store.index.read_bytes() == original


@pytest.fixture
def usb_context(monkeypatch, request):
    # These are localhost HTTP fixture endpoints tagged by the server's registered
    # endpoint layer. Stub transport resolution so tests can never touch real USB.
    original = connections.manual_endpoints
    registered = {}
    def tagged(*args, **kwargs):
        values = [e.with_properties({"transport": "usb", "usb_udid": UDID_A}) for e in original(*args, **kwargs)]
        for e in values: registered.setdefault(e.connection_id, []).append(e.properties)
        return values
    monkeypatch.setattr(connections, "manual_endpoints", tagged)
    original_probe = connections.probe_endpoint
    def observed(*args, **kwargs):
        endpoint = original_probe(*args, **kwargs)
        registered.setdefault(endpoint.connection_id, []).append(endpoint.properties)
        return endpoint
    monkeypatch.setattr(connections, "probe_endpoint", observed)
    for module in (cli, connections, panel_resources, device_api, process_transport, http_mcp): monkeypatch.setattr(module, "resolve_endpoint", lambda e: e)
    a, b, send = request.getfixturevalue("context")
    def replace_owner(device, udid):
        for properties in registered[device["id"]]: properties["usb_udid"] = udid
    return a, b, send, replace_owner


def test_http_server_uses_registered_usb_owner_not_client_supplied_key(usb_context):
    a, moved, send, replace_owner = usb_context
    a["binary_payload"] = b"real-localhost-A\0\xff"
    code, raw, _ = send(f"/api/apps/{BUNDLE}/tools/dump/image?name=Demo&processGeneration=generation-a", a)
    assert code == 200
    code, raw_history, _ = send(f"/api/apps/{BUNDLE}/artifacts", moved)
    history = json.loads(raw_history); item = history["artifacts"][0]
    assert code == 200 and not history["tasks"] and item["source"]["deviceId"] == a["id"]
    code, cached, headers = send(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", moved)
    assert code == 200 and cached == b"real-localhost-A\0\xff" and headers["X-IDH-Process-Generation"] == "generation-a"
    replace_owner(a, UDID_B)
    code, raw_history, _ = send(f"/api/apps/{BUNDLE}/artifacts", a)
    assert code == 200 and not json.loads(raw_history)["artifacts"]
    code, body, _ = send(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", a)
    assert code == 404 and b"real-localhost-A" not in body
    code, body, _ = send(f"/api/apps/{BUNDLE}/artifacts?ownershipKey={item['source']['ownershipKey']}", a)
    assert code == 400 and b"real-localhost-A" not in body
