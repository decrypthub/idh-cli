from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os

import pytest

from idh.artifact_store import ArtifactStore
from idh.device_api import DeviceError
from idh.process_transport import ProcessReply


SOURCE = {"deviceId": "fixture-device-a", "ownershipKey": "fixture-device-a", "bundleId": "com.example.fixture",
          "processGeneration": "generation-a", "pid": 101}


def reply(value=None, *, raw=None, source=SOURCE, status=200, content_type=None):
    body = json.dumps(value).encode() if raw is None else raw
    return ProcessReply(status, body, content_type or ("application/json" if raw is None else "application/octet-stream"),
        (("X-IDH-Process-Generation", source["processGeneration"]), ("X-IDH-Process-Pid", str(source["pid"]))))


def history(store, source=SOURCE):
    return store.snapshot(source["ownershipKey"], source["bundleId"])


def test_empty_is_local_not_phone_truth_and_no_files_invented(tmp_path):
    store = ArtifactStore(tmp_path)
    state = history(store)
    assert state["origin"] == "pc-observed-receipts" and state["phoneStateAuthoritative"] is False
    assert state["tasks"] == [] and not store.index.exists()
    store.observe_status(SOURCE, reply({"state": "idle", "mode": "", "binReady": False, "ipaReady": False}))
    assert history(store)["tasks"] == [] and not store.index.exists()


def test_true_start_running_done_and_real_binary_bytes_survive_restart(tmp_path):
    store = ArtifactStore(tmp_path)
    task = store.begin(SOURCE, "bin")
    assert history(store)["tasks"][0]["state"] == "unconfirmed"
    store.start_reply(task, reply({"started": True}))
    assert history(store)["tasks"][0]["deviceAccepted"] is True
    store.observe_status(SOURCE, reply({"state": "running", "mode": "bin", "progress": 45, "stage": "decrypt"}))
    row = history(store)["tasks"][0]
    assert row["state"] == "running" and row["progress"] == 45 and not row["artifacts"]
    store.observe_status(SOURCE, reply({"state": "done", "mode": "bin", "progress": 100, "binReady": True, "binName": "Fixture.bin"}))
    assert history(store)["tasks"][0]["ready"] == {"bin": "Fixture.bin"}
    assert not history(store)["tasks"][0]["artifacts"], "ready is not proof that PC received a file"
    raw = b"\xcf\xfa\xed\xfe\0\xffraw\r\n\0"
    store.record_bytes(SOURCE, "bin", "Fixture.bin", reply(raw=raw))
    restarted = ArtifactStore(tmp_path)
    restored = history(restarted)["tasks"][0]
    assert restored["id"] == task and restored["state"] == "done"
    assert not restored["artifacts"], "A device file receipt has no task ID; do not invent correlation"
    artifact = history(restarted)["artifacts"][0]
    assert artifact["bytes"] == len(raw) and artifact["sha256"] == hashlib.sha256(raw).hexdigest()
    item, recovered = restarted.download(artifact["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])
    assert recovered == raw and item["receipt"]["headers"] == [[k, v] for k, v in reply(raw=raw).source_headers]


def test_restart_never_freezes_old_running_as_current(tmp_path, monkeypatch):
    store = ArtifactStore(tmp_path)
    task = store.begin(SOURCE, "ipa"); store.start_reply(task, reply({"started": True}))
    assert history(ArtifactStore(tmp_path))["tasks"][0]["state"] == "unconfirmed"
    import idh.artifact_store as module
    now = module.time.time()
    monkeypatch.setattr(module.time, "time", lambda: now + 16)
    assert history(store)["tasks"][0]["state"] == "unconfirmed"
    store.observe_status(SOURCE, reply({"state": "running", "mode": "ipa", "progress": 50}))
    assert history(store)["tasks"][0]["state"] == "running"


@pytest.mark.parametrize("cause", ["device_timeout", "client_cancelled_completion_unconfirmed", "process_source_mismatch"])
def test_timeout_cancel_or_no_receipt_is_not_false_success_or_device_cancel(tmp_path, cause):
    store = ArtifactStore(tmp_path)
    task = store.begin(SOURCE, "bin"); store.unconfirmed(task, cause)
    row = history(ArtifactStore(tmp_path))["tasks"][0]
    assert row["state"] == "unconfirmed" and row["deviceAccepted"] is False and row["error"] == cause
    assert not row["artifacts"]


def test_rejected_request_and_device_task_failure_are_distinct(tmp_path):
    store = ArtifactStore(tmp_path)
    rejected = store.begin(SOURCE, "bin")
    store.start_reply(rejected, reply({"error": "already_running"}, status=409))
    row = history(store)["tasks"][0]
    assert row["state"] == "failed" and not row["deviceAccepted"]
    task = store.begin(SOURCE, "ipa"); store.start_reply(task, reply({"started": True}))
    store.observe_status(SOURCE, reply({"state": "error", "mode": "ipa", "error": "disk full"}))
    row = history(ArtifactStore(tmp_path))["tasks"][0]
    assert row["state"] == "failed" and row["deviceAccepted"] is True and row["error"] == "disk full"


@pytest.mark.parametrize("bad", [ProcessReply(200, b"binary", "application/octet-stream"),
    ProcessReply(200, b"binary", "application/octet-stream", (("X-IDH-Process-Generation", "wrong"), ("X-IDH-Process-Pid", "101"))),
    ProcessReply(200, b"binary", "application/octet-stream", (("X-IDH-Process-Generation", "generation-a"), ("X-IDH-Process-Pid", "101"), ("X-IDH-Process-Pid", "101"))),
    reply(raw=b""), reply(raw=b'{"error":"no"}', status=404), reply(raw=b'{"error":"no"}', content_type="application/json")])
def test_only_actual_unique_successful_binary_receipts_register_files(tmp_path, bad):
    store = ArtifactStore(tmp_path)
    with pytest.raises(DeviceError): store.record_bytes(SOURCE, "bin", "fixture", bad)
    assert history(store)["tasks"] == [] and not list(tmp_path.rglob("*.blob"))


@pytest.mark.parametrize("value", [{}, {"state": "made-up"}, {"state": "running", "progress": .5},
    {"state": "running", "progress": 101}, {"state": "done", "binReady": "true"}])
def test_malformed_status_does_not_invent_tasks(tmp_path, value):
    store = ArtifactStore(tmp_path)
    with pytest.raises(DeviceError): store.observe_status(SOURCE, reply(value))
    assert history(store)["tasks"] == []


def test_different_devices_same_bundle_and_generation_and_new_generations_stay_separate(tmp_path):
    store = ArtifactStore(tmp_path)
    sources = [SOURCE, {**SOURCE, "deviceId": "fixture-device-b", "ownershipKey": "physical-b"},
               {**SOURCE, "processGeneration": "new-generation", "pid": 202}]
    for i, source in enumerate(sources): store.record_bytes(source, "bin", "same", reply(raw=bytes([i + 1]), source=source))
    assert len(history(store)["artifacts"]) == 2 and len(history(store, sources[1])["artifacts"]) == 1
    assert not history(store)["tasks"]
    artifact = history(store)["artifacts"][-1]
    with pytest.raises(DeviceError) as error: store.download(artifact["id"], sources[1]["ownershipKey"], SOURCE["bundleId"])
    assert error.value.code == "artifact_not_found"
    assert store.download(artifact["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])[1] == b"\x01"


def test_new_task_cannot_replace_historical_immutable_cached_bytes(tmp_path):
    store = ArtifactStore(tmp_path)
    store.record_bytes(SOURCE, "bin", "same", reply(raw=b"old"))
    task = store.begin(SOURCE, "bin"); store.start_reply(task, reply({"started": True}))
    store.record_bytes(SOURCE, "bin", "same", reply(raw=b"new"))
    rows = history(ArtifactStore(tmp_path))
    assert len(rows["tasks"]) == 1 and len(rows["artifacts"]) == 2
    assert not rows["tasks"][0]["artifacts"]
    assert store.download(rows["artifacts"][1]["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])[1] == b"old"
    assert store.download(rows["artifacts"][0]["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])[1] == b"new"


@pytest.mark.parametrize("mutation", ["missing", "wrong-size", "wrong-sha"])
def test_missing_changed_or_corrupt_file_is_never_fetched_from_other_process(tmp_path, mutation):
    store = ArtifactStore(tmp_path); store.record_bytes(SOURCE, "bin", "fixture", reply(raw=b"original"))
    artifact = history(store)["artifacts"][0]
    path = store.cache / artifact["cacheFile"]
    if mutation == "missing": path.unlink()
    else: path.write_bytes(b"x" if mutation == "wrong-size" else b"tampered")
    with pytest.raises(DeviceError) as error: store.download(artifact["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])
    assert error.value.code == ("artifact_cache_missing" if mutation == "missing" else "artifact_cache_corrupt")


def test_bounded_cache_preserves_user_originals_and_does_not_promise_recovery(tmp_path):
    original = tmp_path / "user-original.macho"; original.write_bytes(b"DO NOT DELETE")
    store = ArtifactStore(tmp_path, max_cache_bytes=4, max_artifact_bytes=3)
    for raw in [b"12", b"34", b"56", b"large"]: store.record_bytes(SOURCE, "image", raw.hex(), reply(raw=raw))
    artifacts = history(store)["artifacts"]
    assert {a["cacheState"] for a in artifacts} == {"cached", "item_budget_exceeded", "cache_budget_exceeded"}
    assert sum(p.stat().st_size for p in store.cache.glob("*.blob")) == 4 and original.read_bytes() == b"DO NOT DELETE"
    for item in artifacts:
        if item["cacheState"] != "cached":
            with pytest.raises(DeviceError) as error: store.download(item["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])
            assert error.value.code == "artifact_not_cached"


@pytest.mark.parametrize("raw", [b"{BROKEN", b'{"schemaVersion":0,"tasks":[],"artifacts":[]}', b'[]'])
def test_corrupt_index_is_visible_and_original_bytes_never_overwritten(tmp_path, raw):
    store = ArtifactStore(tmp_path); store.directory.mkdir(exist_ok=True); store.index.write_bytes(raw)
    for operation in [lambda: history(store), lambda: store.begin(SOURCE, "bin")]:
        with pytest.raises(DeviceError) as error: operation()
        assert error.value.code == "artifact_index_corrupt"
    assert store.index.read_bytes() == raw


def test_atomic_write_error_preserves_previous_index(tmp_path, monkeypatch):
    store = ArtifactStore(tmp_path); store.begin(SOURCE, "bin"); before = store.index.read_bytes()
    monkeypatch.setattr(os, "replace", lambda *_: (_ for _ in ()).throw(OSError("fixture disk failure")))
    with pytest.raises(OSError): store.begin(SOURCE, "ipa")
    assert store.index.read_bytes() == before and not list(tmp_path.glob(".ledger-*.tmp"))


def test_metadata_budget_does_not_evict_completed_history(tmp_path, monkeypatch):
    import idh.artifact_store as module
    monkeypatch.setattr(module, "MAX_TASKS", 1)
    store = ArtifactStore(tmp_path); store.begin(SOURCE, "bin"); before = store.index.read_bytes()
    with pytest.raises(DeviceError) as error: store.begin(SOURCE, "ipa")
    assert error.value.code == "artifact_index_budget_exceeded" and store.index.read_bytes() == before


def test_parallel_service_instances_share_atomic_ledger_without_lost_rows(tmp_path):
    def record(i):
        ArtifactStore(tmp_path).record_bytes(SOURCE, "image", str(i), reply(raw=str(i).encode()))
    with ThreadPoolExecutor(max_workers=4) as pool: list(pool.map(record, range(12)))
    snapshot = history(ArtifactStore(tmp_path)); rows = snapshot["artifacts"]
    assert len(rows) == 12 and len({row["id"] for row in rows}) == 12
    assert not snapshot["tasks"] and all(row["taskId"] is None for row in rows)


def test_index_path_traversal_is_rejected_without_reading_user_file(tmp_path):
    store = ArtifactStore(tmp_path); store.record_bytes(SOURCE, "bin", "safe", reply(raw=b"safe"))
    data = json.loads(store.index.read_bytes()); data["artifacts"][0]["cacheFile"] = "../../user-original"
    store.index.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(DeviceError) as error: history(store)
    assert error.value.code == "artifact_index_corrupt"
