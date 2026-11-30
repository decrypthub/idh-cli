import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import pytest

from idh.host_workspace import export_workspace
from idh.settings import DEFAULTS


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    config, settings = tmp_path / "connections.json", tmp_path / "settings.json"
    monkeypatch.setenv("IDH_CONFIG_PATH", str(config)); monkeypatch.setenv("IDH_SETTINGS_PATH", str(settings))
    config.write_bytes(b'{ "version": 2, "endpoints": [] }\n')
    settings.write_text(json.dumps(DEFAULTS) + "\n", encoding="utf-8")
    before = config.read_bytes(), settings.read_bytes()
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src"), "PYTHONDONTWRITEBYTECODE": "1"}
    env.pop("IDH_AUTO_UPDATE", None)
    return tmp_path, config, settings, before, env


def wait_file(path, process):
    deadline = time.monotonic() + 10
    while not path.exists():
        assert process.poll() is None, process.communicate()
        assert time.monotonic() < deadline, str(path)
        time.sleep(0.01)


def make_request(directory, name, document, revision):
    file = directory / (name + ".json")
    file.write_text(json.dumps({"confirmed": True, "expectedRevision": revision, "document": document}), encoding="utf-8")
    return file


PAUSED_RESTORE = r'''
import json,sys,time
from pathlib import Path
import idh.host_workspace as h
folder=Path(sys.argv[2]); original=h._snapshot; first=True
def snapshot():
 global first
 value=original()
 if first:
  first=False; (folder/'a-ready').write_text('ready')
  deadline=time.monotonic()+10
  while not (folder/'release-a').exists():
   if time.monotonic()>deadline: raise TimeoutError('controlled release timeout')
   time.sleep(.01)
 return value
h._snapshot=snapshot
try: print(json.dumps(h.restore_workspace(json.loads(Path(sys.argv[1]).read_text()))))
except h.HostWorkspaceError as e: print(json.dumps({'error':e.code}));sys.exit(3)
'''

PLAIN_RESTORE = r'''
import json,sys
from pathlib import Path
from idh.host_workspace import restore_workspace,HostWorkspaceError
try: print(json.dumps(restore_workspace(json.loads(Path(sys.argv[1]).read_text()))))
except HostWorkspaceError as e: print(json.dumps({'error':e.code}));sys.exit(3)
'''


def test_two_cli_processes_with_same_revision_have_one_winner(workspace):
    directory, _config, _settings, _before, env = workspace
    doc = export_workspace(); changed = copy.deepcopy(doc); changed["settings"]["last_update_version"] = "A"
    a = make_request(directory, "a", changed, doc["revision"])
    changed = copy.deepcopy(doc); changed["settings"]["last_update_version"] = "B"
    b = make_request(directory, "b", changed, doc["revision"])
    first = subprocess.Popen([sys.executable, "-B", "-c", PAUSED_RESTORE, str(a), str(directory)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    second = None
    try:
        wait_file(directory / "a-ready", first)
        second = subprocess.Popen([sys.executable, "-B", "-c", PLAIN_RESTORE, str(b)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        (directory / "release-a").write_text("release")
        out_a, err_a = first.communicate(timeout=15); out_b, err_b = second.communicate(timeout=15)
        assert first.returncode == 0, (out_a, err_a)
        assert second.returncode == 3 and json.loads(out_b)["error"] == "host_configuration_conflict", (out_b, err_b)
        assert export_workspace()["settings"]["last_update_version"] == "A"
    finally:
        (directory / "release-a").write_text("release")
        for child in [first, second]:
            if child and child.poll() is None: child.kill(); child.wait()


def test_public_cli_settings_writer_merges_after_restore_not_before(workspace):
    directory, _config, _settings, _before, env = workspace
    doc = export_workspace(); changed = copy.deepcopy(doc); changed["settings"]["last_update_version"] = "retained-A"
    a = make_request(directory, "a", changed, doc["revision"])
    first = subprocess.Popen([sys.executable, "-B", "-c", PAUSED_RESTORE, str(a), str(directory)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        wait_file(directory / "a-ready", first)
        writer = subprocess.Popen([sys.executable, "-B", "-m", "idh", "--no-auto-update", "settings", "--update-interval", "7200.5", "--json"], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        (directory / "release-a").write_text("release")
        assert first.wait(timeout=15) == 0
        stdout, stderr = writer.communicate(timeout=15)
        assert writer.returncode == 0, stderr
        assert json.loads(stdout)["last_update_version"] == "retained-A"
        assert export_workspace()["settings"]["update_interval"] == 7200.5
    finally:
        (directory / "release-a").write_text("release")
        if first.poll() is None: first.kill(); first.wait()
        first.stdout.close(); first.stderr.close()


@pytest.mark.parametrize("after_both", [False, True])
def test_restart_never_accepts_half_restored_configuration(workspace, after_both):
    directory, config, settings, before, env = workspace
    doc = export_workspace(); changed = copy.deepcopy(doc)
    changed["connections"] = {"version": 2, "endpoints": [{"url": "http://127.0.0.1:19999/api/device", "kind": "device"}]}
    changed["settings"]["last_update_version"] = "new-complete"
    request = make_request(directory, "request", changed, doc["revision"])
    crash = r'''
import json,os,sys
from pathlib import Path
import idh.host_workspace as h
if sys.argv[2]=='both': h.finish_transaction=lambda *_:os._exit(77)
else:
 original=h._atomic_write
 def write(path,raw):
  if path==h.settings_path():os._exit(77)
  return original(path,raw)
 h._atomic_write=write
h.restore_workspace(json.loads(Path(sys.argv[1]).read_text()))
'''
    result = subprocess.run([sys.executable, "-B", "-c", crash, str(request), "both" if after_both else "half"], env=env, capture_output=True)
    assert result.returncode == 77, result.stderr
    # A brand-new normal CLI process must recover before it reads policy.
    restarted = subprocess.run([sys.executable, "-B", "-m", "idh", "--no-auto-update", "settings", "--json"], env=env, capture_output=True, check=True)
    policy = json.loads(restarted.stdout)
    if after_both:
        assert policy["last_update_version"] == "new-complete"
        assert export_workspace()["connections"] == changed["connections"]
    else:
        assert (config.read_bytes(), settings.read_bytes()) == before
        assert policy["last_update_version"] == DEFAULTS["last_update_version"]
    assert not config.with_name("." + config.name + ".workspace-transaction.json").exists()
