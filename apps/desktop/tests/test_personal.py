import json
from pathlib import Path
import shutil
import subprocess
import sys
import pytest

DESKTOP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DESKTOP / "ui"))
import personal


def test_disjoint_edits_delete_and_null():
    assert personal.combine({"a": 1}, {"a": 1, "x": None}, {"a": 2}) == {"a": 2, "x": None}
    with pytest.raises(personal.ConfigError):
        personal.combine({"a": 1}, {}, {"a": 2})
    with pytest.raises(personal.ConfigError):
        personal.combine({}, {"a": 1}, {"a": 2})


@pytest.mark.parametrize("unsafe", [{"api_key": "a"}, {"nested": [{"token": "b"}]}, {"grant": True}])
def test_exclude_private_data(unsafe):
    with pytest.raises(personal.ConfigError):
        personal.safe(unsafe)


def test_restore_is_offline_and_preserves_history(tmp_path, monkeypatch):
    root = tmp_path / "profiles"
    shutil.copytree(DESKTOP / "mods/ai-customization/tests/fixtures", root)
    monkeypatch.setattr(personal, "ROOT", root)
    monkeypatch.setenv("MODS_PROFILE", "kubuntu-desktop")
    def git(*args):
        subprocess.run(["git", "-c", "commit.gpgsign=false", "-c", "user.name=Fixture",
                        "-c", "user.email=fixture@example.org", *args], cwd=root, check=True)
    git("init", "-b", "settings")
    git("add", ".")
    git("commit", "-m", "Initial settings")
    old = personal.status()["revision"]
    manifest = root / "manifest.json"
    doc = json.loads(manifest.read_text())
    doc["hosts"]["kubuntu-desktop"]["label"] = "Changed"
    manifest.write_text(json.dumps(doc))
    assert personal.operate("publish", dry_run=True)["changes"] == ["manifest.json"]
    git("commit", "-am", "Rename device")
    current = personal.status()["revision"]
    personal.operate("restore", revision=old, dry_run=True)
    assert "Changed" in manifest.read_text()
    personal.operate("restore", revision=old)
    assert "Changed" not in manifest.read_text()
    assert personal.status()["revision"] == current
    with pytest.raises(personal.ConfigError):
        personal.operate("restore", revision=current)
