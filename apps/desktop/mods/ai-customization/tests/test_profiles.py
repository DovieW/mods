"""End-to-end checks in disposable homes. No network, signing agent or real Codex process."""
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/ai-customization"


def profile(home):
    codex = home / ".codex"
    codex.mkdir()
    env = dict(os.environ, HOME=str(home), USERPROFILE=str(home), CODEX_HOME=str(codex),
               LOCALAPPDATA=str(home / "data"), XDG_DATA_HOME=str(home / "data"),
               XDG_STATE_HOME=str(home / "state"), MODS_CONFIG_HOME=str(home / "settings"),
               MODS_PEERS=str(home / "none"), GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    env.pop("MODS_PROFILE", None)
    env.pop("MODS_CONFIG_BRANCH", None)
    return env


def run(env, *args, data=None, success=True):
    result = subprocess.run([sys.executable, "-B", SCRIPT, *args], text=True,
                            input=json.dumps(data) if data else "", capture_output=True,
                            timeout=20, env=env)
    if not success:
        assert result.returncode != 0
        return result.stderr
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout) if result.stdout else {}


def test_work_local_only(tmp_path):
    env = profile(tmp_path)
    web = tmp_path / "data/desktop-mods/agent-profile"
    prefs = tmp_path / ".codex/config.toml"
    prefs.write_text('model="custom"\n')
    initial = run(env, "status")
    assert initial["local_only"] and not web.exists()
    assert initial["profile"] == "local" and initial["manifest"]["shared"]["defaults"] == {"model": "custom"}
    draft = {"base": initial["manifest"], "desired": copy.deepcopy(initial["manifest"])}
    draft["desired"]["shared"]["instructions"] = "Use this computer for testing."
    assert run(env, "publish", data=draft)["state"] == "local"
    assert (tmp_path / ".codex/AGENTS.md").read_text().strip() == draft["desired"]["shared"]["instructions"]
    assert run(env, "sync")["local_only"]
    run(env, "apply", "--check")
    assert prefs.read_text() == 'model="custom"\n'
    assert not (tmp_path / "settings").exists()
    assert (web / "ai/preferences.json").is_file()
    assert not (web / ".git").exists()


def test_git_peer_default_review_and_pending(tmp_path):
    env = profile(tmp_path)
    env["MODS_PROFILE"] = "kubuntu-desktop"
    remote, local = tmp_path / "upstream", tmp_path / "settings"
    shutil.copytree(Path(__file__).parent / "fixtures", remote)
    path = remote / "ai/preferences.json"
    doc = json.loads(path.read_text())
    doc["shared"]["skills"] = {}
    path.write_text(json.dumps(doc))
    (tmp_path / ".codex/config.toml").write_text("\n".join(
        key + "=" + json.dumps(value) for key, value in doc["shared"]["defaults"].items()))
    def git(*args):
        return subprocess.run(["git", "-c", "user.name=fixture", "-c", "user.email=test@example.org", *args],
                              check=True, env=env, cwd=remote, capture_output=True, text=True).stdout.strip()
    git("init", "-b", "personal")
    git("add", ".")
    git("commit", "-m", "First")
    git("clone", str(remote), str(local))
    run(env, "apply")
    doc["shared"]["instructions"] = "An unapproved instruction."
    path.write_text(json.dumps(doc))
    git("commit", "-am", "Incoming instruction")
    assert "Review incoming" in run(env, "sync", success=False)
    active = tmp_path / ".codex/AGENTS.md"
    assert "unapproved" not in active.read_text()
    git("-C", str(local), "merge", "--ff-only", "origin/personal")
    assert "unapproved" in run(env, "preview")["kubuntu-desktop"]["instructions"]
    run(env, "apply")
    assert "unapproved" in active.read_text()
    draft = tmp_path / "state/dotfiles/ai-customization/pending.json"
    draft.write_text(json.dumps({"base": doc, "desired": doc}))
    backup = draft.read_bytes()
    assert "unpublished" in run(env, "sync", success=False)
    assert draft.read_bytes() == backup
    draft.unlink()
    doc["hosts"]["kubuntu-laptop"]["defaults"] = {"model": "other"}
    path.write_text(json.dumps(doc))
    git("commit", "-am", "Disjoint model change")
    assert run(env, "sync")["checkout_updated"]
    assert git("-C", str(local), "rev-parse", "HEAD") == git("rev-parse", "HEAD")
    desired = copy.deepcopy(doc)
    desired["shared"]["instructions"] = "New draft"
    assert "origin" in run(env, "publish", data={"base": doc, "desired": desired}, success=False)
    assert json.loads(draft.read_text())["desired"] == desired
    assert "New draft" not in active.read_text()
