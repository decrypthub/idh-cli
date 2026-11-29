import copy
import json
from pathlib import Path
import threading

import pytest

from idh import host_workspace as host
from idh.contract import DEVICE_PRODUCT_CONTRACT
from idh.models import AppEndpoint
from idh.settings import DEFAULTS


@pytest.fixture
def files(tmp_path, monkeypatch):
    config, settings = tmp_path / "connections.json", tmp_path / "policy/settings.json"
    monkeypatch.setenv("IDH_CONFIG_PATH", str(config))
    monkeypatch.setenv("IDH_SETTINGS_PATH", str(settings))
    return config, settings


def request(document, revision=None):
    return {"confirmed": True, "expectedRevision": revision or document["revision"], "document": document}


def test_empty_workspace_export_is_read_only_and_complete(files):
    doc = host.export_workspace()
    assert doc["connections"] == {"version": 2, "endpoints": []}
    assert doc["settings"] == DEFAULTS
    assert not any(p.exists() for p in files)
    assert doc["format"] == host.FORMAT


def test_full_connections_usb_labels_policy_round_trip_and_original_bytes(files):
    config, settings = files
    source = {"version": 2, "endpoints": [
        {"url": "http://127.0.0.1:19123/api/device", "kind": "device", "usb": "0000-ABCD", "label": "测试手机"},
        {"url": "http://192.168.2.3:8088/api/device", "kind": "device"}],
        "selected": "http://127.0.0.1:19123/api/device"}
    config.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
    original = config.read_bytes()
    doc = host.export_workspace()
    changed = copy.deepcopy(doc)
    changed["settings"]["auto_update"] = False
    result = host.restore_workspace(request(changed))
    assert result["ok"] and result["phoneStateChanged"] is False
    assert host.export_workspace()["connections"] == source
    assert host.export_workspace()["settings"]["auto_update"] is False
    recovery = json.loads(Path(result["recoveryFile"]).read_text(encoding="utf-8"))
    assert recovery["connectionsUtf8"].encode("utf-8") == original
    assert recovery["settingsUtf8"] is None
    restored = host.restore_workspace(request(doc, result["revision"]))
    assert restored["ok"]
    assert host.export_workspace()["settings"] == DEFAULTS


@pytest.mark.parametrize("mutation", [
    lambda d: d["connections"].update(selected="http://wrong:8088/api/device"),
    lambda d: d["connections"].update(endpoints=[{"url": "file:///C:/secret"}]),
    lambda d: d["connections"].update(endpoints=[{"url": "http://user:pass@localhost:8088"}]),
    lambda d: d["connections"].update(endpoints=[{"url": "http://localhost:8088", "kind": "unknown"}]),
    lambda d: d["connections"].update(endpoints=[{"url": "http://localhost:8088", "usb": "../secret"}]),
    lambda d: d["connections"].update(endpoints=[{"url": "http://localhost:8088", "path": "/tmp"}]),
    lambda d: d["connections"].update(endpoints=[{"url": "http://localhost:8088"}] * 2),
    lambda d: d["settings"].update(auto_update="false"),
    lambda d: d["settings"].update(update_interval=True),
    lambda d: d["settings"].update(last_update_check=float("nan")),
    lambda d: d["settings"].update(update_interval=10**1000),
    lambda d: d["settings"].update(prompt_registry="file:///secret"),
    lambda d: d["settings"].update(unknown="ignored would lose data"),
    lambda d: d.update(format="other/1"),
])
def test_invalid_backup_is_rejected_before_any_write(files, mutation):
    doc = host.export_workspace()
    mutation(doc)
    with pytest.raises(host.HostWorkspaceError):
        host.restore_workspace(request(doc))
    assert not any(p.exists() for p in files)
    assert not list(files[0].parent.glob("host-recovery-*.json"))


def test_confirmation_and_external_revision_conflict_preserve_config(files):
    doc = host.export_workspace()
    bad = request(doc); bad["confirmed"] = 1
    with pytest.raises(host.HostWorkspaceError, match="confirmation"):
        host.restore_workspace(bad)
    files[0].write_bytes(b'{"version":2,"endpoints":[]}\n')
    before = files[0].read_bytes()
    with pytest.raises(host.HostWorkspaceError, match="conflict"):
        host.restore_workspace(request(doc))
    assert files[0].read_bytes() == before
    assert not files[1].exists()


def test_second_file_failure_restores_original_exact_bytes(files, monkeypatch):
    config, settings = files
    config.write_bytes(b'{ "version": 2, "endpoints": [] }\n')
    doc = host.export_workspace(); original = config.read_bytes()
    real = host._atomic_write
    def fail_settings(path, raw):
        if path == settings:
            raise OSError("controlled failure")
        return real(path, raw)
    monkeypatch.setattr(host, "_atomic_write", fail_settings)
    with pytest.raises(host.HostWorkspaceError, match="original_restored"):
        host.restore_workspace(request(doc))
    assert config.read_bytes() == original and not settings.exists()


def test_concurrent_restores_have_one_winner(files):
    doc = host.export_workspace(); outcomes = []
    def run(value):
        own = copy.deepcopy(doc); own["settings"]["last_update_version"] = value
        try:
            host.restore_workspace(request(own)); outcomes.append("ok")
        except host.HostWorkspaceError as error:
            outcomes.append(error.code)
    workers = [threading.Thread(target=run, args=(str(i),)) for i in range(2)]
    for worker in workers: worker.start()
    for worker in workers: worker.join()
    assert sorted(outcomes) == ["host_configuration_conflict", "ok"]


def test_diagnostics_is_bounded_read_only_and_identifies_mcp_owner():
    seen = []
    endpoints = [AppEndpoint.from_url("http://127.0.0.1:" + str(port)) for port in [18001, 18002]]
    def read(endpoint, path):
        seen.append((endpoint.port, path))
        if endpoint.port == 18002: raise OSError("offline")
        return 200, {"ok": True, "service": "idhjd", "apps": [], "productContract": DEVICE_PRODUCT_CONTRACT}
    result = host.diagnostics(endpoints, read)
    assert result["mcpProvider"] == "CLI" and result["devices"][0]["contractMatches"]
    assert result["devices"][1]["online"] is False
    assert sorted(seen) == [(18001, "/health"), (18002, "/health")]
