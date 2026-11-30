import json
import os
from pathlib import Path
import subprocess
import sys

from idh.host_workspace import export_workspace, restore_workspace
from idh.settings import load_settings


def test_public_cli_float_intervals_survive_backup_restore_and_reload(tmp_path, monkeypatch):
    monkeypatch.setenv("IDH_CONFIG_PATH", str(tmp_path / "connections.json"))
    monkeypatch.setenv("IDH_SETTINGS_PATH", str(tmp_path / "settings.json"))
    root = Path(__file__).resolve().parents[1]
    env = {**os.environ, "PYTHONPATH": str(root / "src"), "PYTHONDONTWRITEBYTECODE": "1"}
    env.pop("IDH_AUTO_UPDATE", None)
    result = subprocess.run([sys.executable, "-X", "utf8", "-B", "-m", "idh", "--no-auto-update", "settings",
                             "--update-interval", "3600.5", "--prompt-interval", "7200.25", "--json"],
                            env=env, cwd=root, capture_output=True, text=True, encoding="utf-8", check=True)
    document = json.loads(result.stdout)
    assert document["update_interval"] == 3600.5 and document["prompt_interval"] == 7200.25
    backup = export_workspace()
    assert backup["settings"]["update_interval"] == 3600.5
    restored = restore_workspace({"confirmed": True, "expectedRevision": backup["revision"], "document": backup})
    assert restored["ok"]
    loaded = load_settings()
    assert loaded["update_interval"] == 3600.5 and loaded["prompt_interval"] == 7200.25
