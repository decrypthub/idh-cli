from idh import connections, panel_resources
import hashlib
import json
from pathlib import Path

from test_panel_dump_source import context, BUNDLE


def ledger(request, device):
    code, raw, _ = request(f"/api/apps/{BUNDLE}/artifacts", device)
    assert code == 200, raw
    return json.loads(raw)


def test_real_http_dump_receipts_cache_and_old_generation_never_downloads_new_process(context):
    a, b, request = context
    assert ledger(request, a)["tasks"] == []
    a["json_payload"] = {"started": True}
    code, _, _ = request(f"/api/apps/{BUNDLE}/tools/dump?mode=bin&processGeneration=generation-a", a, body=b"{}")
    assert code == 200
    a["json_payload"] = {"state": "done", "mode": "bin", "progress": 100, "binReady": True, "binName": "fixture.bin"}
    code, _, _ = request(f"/api/apps/{BUNDLE}/tools/dump/status?processGeneration=generation-a", a)
    assert code == 200
    assert not ledger(request, a)["tasks"][0]["artifacts"]
    raw = b"\xcf\xfa\xed\xfe\x00actual\xff\r\n"; a["binary_payload"] = raw
    code, observed, _ = request(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a", a)
    assert code == 200 and observed == raw
    state = ledger(request, a); artifact = state["artifacts"][0]
    assert artifact["taskId"] is None and not state["tasks"][0]["artifacts"]
    assert artifact["bytes"] == len(raw) and artifact["sha256"] == hashlib.sha256(raw).hexdigest()
    assert not ledger(request, b)["tasks"]
    a["apps"] = [{"bundleId": BUNDLE, "processGeneration": "new-generation", "pid": 303}]
    code, rejected, _ = request(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a", a)
    assert code == 409 and b"actual" not in rejected
    calls = len(a["calls"])
    code, recovered, headers = request(f"/api/apps/{BUNDLE}/artifacts/{artifact['id']}/download", a)
    assert code == 200 and recovered == raw and len(a["calls"]) == calls
    assert headers["X-IDH-Artifact-Source"] == "pc-verified-cache"
    assert headers["X-IDH-Process-Generation"] == "generation-a"
    code, wrong_device, _ = request(f"/api/apps/{BUNDLE}/artifacts/{artifact['id']}/download", b)
    assert code == 404 and wrong_device != raw


def test_offline_agent_history_is_available_but_cache_failure_explicit(context):
    a, _, request = context
    a["binary_payload"] = b"actual-artifact"
    code, _, _ = request(f"/api/apps/{BUNDLE}/tools/dump/image?name=Fixture&processGeneration=generation-a", a)
    assert code == 200
    state = ledger(request, a); item = state["artifacts"][0]
    a["apps"] = []
    assert len(ledger(request, a)["artifacts"]) == 1 and not ledger(request, a)["tasks"]
    (Path(state["cachePath"]) / item["cacheFile"]).write_bytes(b"tampered-------")
    code, body, _ = request(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", a)
    assert code == 409 and json.loads(body)["error"] == "artifact_cache_corrupt"


def test_bad_source_receipt_never_creates_a_downloadable_artifact(context):
    a, _, request = context; a["receipt_pid"] = ["202"]
    code, body, _ = request(f"/api/apps/{BUNDLE}/tools/dump/image?name=Fixture&processGeneration=generation-a", a)
    assert code == 409 and b"SECRET-ARTIFACT" not in body
    assert not ledger(request, a)["tasks"]


def test_damaged_pc_index_does_not_break_original_phone_download(context):
    a, _, request = context
    state = ledger(request, a); index = Path(state["indexPath"]); index.write_bytes(b"BROKEN-KEEP-ORIGINAL")
    a["binary_payload"] = b"original-native-bytes"
    code, raw, _ = request(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a", a)
    assert code == 200 and raw == b"original-native-bytes"
    code, body, _ = request(f"/api/apps/{BUNDLE}/artifacts", a)
    assert code == 409 and json.loads(body)["error"] == "artifact_index_corrupt"
    assert index.read_bytes() == b"BROKEN-KEEP-ORIGINAL"


def test_local_history_and_cached_download_never_open_a_device_or_usb_connection(context, monkeypatch):
    a, _, request = context
    a["binary_payload"] = b"cache-survives-offline"
    code, _, _ = request(f"/api/apps/{BUNDLE}/tools/dump/image?name=Fixture&processGeneration=generation-a", a)
    assert code == 200
    state = ledger(request, a); item = state["artifacts"][0]
    def no_device(*args, **kwargs): raise AssertionError("local history must not touch device/USB")
    monkeypatch.setattr(panel_resources, "request_panel_json", no_device)
    monkeypatch.setattr(panel_resources, "DeviceClient", no_device)
    assert ledger(request, a)["artifacts"][0]["id"] == item["id"]
    code, body, _ = request(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", a)
    assert code == 200 and body == b"cache-survives-offline"
