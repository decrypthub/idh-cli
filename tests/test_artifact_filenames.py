import hashlib
import io
import json
from pathlib import Path
import zipfile

import pytest

from idh.artifact_store import ArtifactStore
from idh.device_api import DeviceError
from idh.process_transport import ProcessReply
from test_panel_dump_source import context, BUNDLE

SOURCE = {"deviceId": "filename-fixture", "ownershipKey": "filename-fixture", "bundleId": BUNDLE,
          "processGeneration": "filename-fixture-g", "pid": 123}


def zip_bytes():
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive: archive.writestr("Fixture", b"\xcf\xfa\xed\xfeactual-macho-in-zip")
    return output.getvalue()


def record(store, raw, *, name="bin", kind="bin", content_type="application/octet-stream"):
    reply = ProcessReply(200, raw, content_type, (("X-IDH-Process-Generation", SOURCE["processGeneration"]),
                                                ("X-IDH-Process-Pid", str(SOURCE["pid"]))))
    store.record_bytes(SOURCE, kind, name, reply)
    return store.snapshot(SOURCE["ownershipKey"], SOURCE["bundleId"])["artifacts"][0]


@pytest.mark.parametrize("content_type", ["application/octet-stream", "application/zip", "application/x-mach-binary"])
def test_actual_zip_extension_never_comes_from_dump_bin_or_conflicting_mime(tmp_path, content_type):
    raw = zip_bytes(); store = ArtifactStore(tmp_path); item = record(store, raw, content_type=content_type)
    assert item["filename"] == "bin.zip" and item["taskId"] is None
    recovered, body = store.download(item["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])
    assert body == raw and recovered["sha256"] == hashlib.sha256(raw).hexdigest()
    assert recovered["filename"] == "bin.zip" and recovered["receipt"] == item["receipt"]


@pytest.mark.parametrize("magic", [b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xfe\xed\xfa\xce"])
def test_actual_thin_macho_overrides_zip_name_and_confused_mime(tmp_path, magic):
    store = ArtifactStore(tmp_path); item = record(store, magic + b"actual-body", name="Demo.zip", content_type="application/zip")
    assert item["filename"] == "Demo.macho"


@pytest.mark.parametrize("kind", ["bin", "ipa", "image"])
@pytest.mark.parametrize("mime", ["application/octet-stream", "application/zip"])
def test_unknown_bytes_keep_safe_generic_extension_not_guessed_from_kind_or_mime(tmp_path, kind, mime):
    item = record(ArtifactStore(tmp_path), b"unknown-format", name="Demo.ipa", kind=kind, content_type=mime)
    assert item["filename"] == "Demo.bin"


@pytest.mark.parametrize("name", ["../../secret.bin", "..\\..\\secret.bin", 'x.bin\r\nInjected: yes',
    '%2e%2e%2fsecret%0d%0aInjected%3a-yes.bin', '"; filename="evil.exe', "CON", "ＡＵＸ", "名字.bin"])
def test_filename_is_safe_for_headers_paths_and_windows_names(tmp_path, name):
    store = ArtifactStore(tmp_path); item = record(store, zip_bytes(), name=name)
    assert item["filename"].endswith(".zip") and len(item["filename"]) <= 140
    assert not any(c in item["filename"] for c in '\r\n/\\"')
    assert item["filename"].split(".", 1)[0].upper() not in {"CON", "AUX"}
    assert store.download(item["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])[0]["filename"] == item["filename"]


def test_bad_content_type_cannot_inject_headers_or_register_a_file(tmp_path):
    store = ArtifactStore(tmp_path)
    with pytest.raises(DeviceError): record(store, zip_bytes(), content_type="application/zip\r\nInjected: yes")
    assert not store.snapshot(SOURCE["ownershipKey"], SOURCE["bundleId"])["artifacts"]


def test_current_persisted_filename_is_not_migrated_during_cache_reads(tmp_path):
    store = ArtifactStore(tmp_path); raw = zip_bytes(); item = record(store, raw)
    data = json.loads(store.index.read_bytes()); data["artifacts"][0]["filename"] = "current-label.zip"
    store.index.write_text(json.dumps(data), encoding="utf-8"); original_index = store.index.read_bytes()
    original_blob = (store.cache / item["cacheFile"]).read_bytes()
    listed = store.snapshot(SOURCE["ownershipKey"], SOURCE["bundleId"])["artifacts"][0]
    downloaded, body = store.download(item["id"], SOURCE["ownershipKey"], SOURCE["bundleId"])
    assert listed["filename"] == downloaded["filename"] == "current-label.zip"
    assert store.index.read_bytes() == original_index and (store.cache / item["cacheFile"]).read_bytes() == original_blob == body == raw
    for field in ("source", "sha256", "bytes", "receipt", "taskId"):
        assert listed[field] == downloaded[field] == item[field]


def test_real_cli_http_current_cached_zip_has_usable_disposition_and_unchanged_bytes(context):
    a, _, send = context; raw = zip_bytes(); a["binary_payload"] = raw
    code, body, _ = send(f"/api/apps/{BUNDLE}/tools/dump/download?kind=bin&processGeneration=generation-a", a)
    assert code == 200 and body == raw
    code, state, _ = send(f"/api/apps/{BUNDLE}/artifacts", a); state = json.loads(state); item = state["artifacts"][0]
    index = Path(state["indexPath"]); original_index = index.read_bytes(); calls = len(a["calls"])
    code, state, _ = send(f"/api/apps/{BUNDLE}/artifacts", a)
    assert code == 200 and json.loads(state)["artifacts"][0]["filename"] == "bin.zip"
    code, body, headers = send(f"/api/apps/{BUNDLE}/artifacts/{item['id']}/download", a)
    assert code == 200 and headers["Content-Disposition"] == 'attachment; filename="bin.zip"'
    assert body == raw and headers["X-IDH-Artifact-Sha256"] == hashlib.sha256(raw).hexdigest()
    assert headers["X-IDH-Process-Generation"] == "generation-a" and headers.get("Injected") is None
    assert index.read_bytes() == original_index and len(a["calls"]) == calls
