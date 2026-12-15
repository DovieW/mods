from pathlib import Path
import os
import sys
import subprocess
import json
import pytest

CLI = Path(__file__).resolve().parents[1] / "ui/main.py"


def invoke(root, *args, code=0):
    result = subprocess.run([sys.executable, "-I", CLI, *args, "--json"], capture_output=True,
                            env=dict(os.environ, XDG_DATA_HOME=str(root), LOCALAPPDATA=str(root), HOME=str(root)))
    assert result.returncode == code, result.stderr
    return json.loads(result.stdout)


def test_every_action_discoverable_without_side_effects(tmp_path):
    data = invoke(tmp_path, "schema")
    assert "screenshot actions" in data["commands"]
    assert invoke(tmp_path, "search", "clipboard")
    assert invoke(tmp_path, "info", "remote-send")["id"] == "remote-send"
    invoke(tmp_path, "doctor")
    assert not invoke(tmp_path, "android", "status")["device_contacted"]
    assert not list(tmp_path.iterdir())


def test_error_and_disable(tmp_path):
    assert invoke(tmp_path, "whatever", code=2)["error"]["code"] == 2
    assert invoke(tmp_path, "disable", "screenshot-tools", "--dry-run")["dry_run"]
    assert invoke(tmp_path, "screenshot", "edit", "--dry-run")["dry_run"]
    invoke(tmp_path, "disable", "screenshot-tools")
    invoke(tmp_path, "screenshot", "edit", code=1)
    invoke(tmp_path, "enable", "screenshot-tools")
    assert invoke(tmp_path, "screenshot", "edit", "--dry-run")["dry_run"]
