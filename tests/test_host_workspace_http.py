import copy
import json
import os
from pathlib import Path
from queue import Queue
import subprocess
import sys
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest


@pytest.fixture
def panel(tmp_path):
    root = Path(__file__).resolve().parents[1]
    env = {**os.environ, "PYTHONPATH": str(root / "src"), "PYTHONDONTWRITEBYTECODE": "1",
           "PYTHONIOENCODING": "utf-8", "IDH_CONFIG_PATH": str(tmp_path / "connections.json"),
           "IDH_SETTINGS_PATH": str(tmp_path / "settings.json")}
    process = subprocess.Popen([sys.executable, "-X", "utf8", "-B", "-m", "idh", "--no-auto-update", "panel", "--bind", "127.0.0.1:0"],
                               env=env, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
    lines = Queue()
    def read():
        for line in process.stderr:
            lines.put(line.strip())
    worker = threading.Thread(target=read, daemon=True); worker.start()
    try:
        base = lines.get(timeout=15)
        assert base.startswith("http://127.0.0.1:"), base
        yield base.rstrip("/"), tmp_path
    finally:
        process.terminate(); process.wait(timeout=10)
        process.stdout.close(); process.stderr.close(); worker.join(timeout=2)


def wire(base, path, payload=None, origin=True, method=None):
    body = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if origin: headers["Origin"] = base
    request = Request(base + path, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read())
    except HTTPError as error:
        return error.code, json.loads(error.read())


def test_local_backup_and_diagnostics_work_without_device(panel):
    base, directory = panel
    status, backup = wire(base, "/api/host-workspace/backup")
    assert status == 200 and backup["connections"]["endpoints"] == []
    status, report = wire(base, "/api/host-workspace/diagnostics")
    assert status == 200 and report["devices"] == [] and report["mcpProvider"] == "CLI"
    assert not (directory / "connections.json").exists()
    assert not (directory / "settings.json").exists()


def test_restore_real_http_requires_origin_confirmation_and_current_revision(panel):
    base, directory = panel
    _, backup = wire(base, "/api/host-workspace/backup")
    changed = copy.deepcopy(backup); changed["settings"]["auto_update"] = False
    request = {"confirmed": True, "expectedRevision": backup["revision"], "document": changed}
    assert wire(base, "/api/host-workspace/restore", request, origin=False)[0] == 403
    assert wire(base, "/api/host-workspace/restore", {**request, "confirmed": False})[0] == 403
    assert not (directory / "connections.json").exists()
    status, result = wire(base, "/api/host-workspace/restore", request)
    assert status == 200 and result["ok"] and result["phoneStateChanged"] is False
    assert Path(result["recoveryFile"]).is_file()
    assert wire(base, "/api/host-workspace/restore", request)[0] == 409
    _, current = wire(base, "/api/host-workspace/backup")
    assert current["settings"]["auto_update"] is False
    status, restored = wire(base, "/api/host-workspace/restore", {**request, "document": backup, "expectedRevision": current["revision"]})
    assert status == 200 and restored["ok"]
    assert wire(base, "/api/host-workspace/backup")[1]["settings"]["auto_update"] is True


@pytest.mark.parametrize("path,method", [("/api/host-workspace/backup", "POST"), ("/api/host-workspace/restore", "GET")])
def test_host_route_wrong_method_does_not_write(panel, path, method):
    base, directory = panel
    assert wire(base, path, {} if method == "POST" else None, method=method)[0] == 405
    assert not (directory / "connections.json").exists()


def test_host_route_does_not_follow_query_or_device_metadata(panel):
    base, directory = panel
    assert wire(base, "/api/host-workspace/backup?__idhDevice=unregistered")[0] == 400
    assert not (directory / "connections.json").exists()
