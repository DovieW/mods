"""Local installation and agent adapters. No CLI invocation or Git writes on import."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
from typing import Protocol

APP = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("MODS_CONFIG_HOME", Path.home() / "repos/mods-config")).expanduser().resolve()
# Only opted-in personal devices use Git. Never try to clone or request access here.
LOCAL_ONLY = not (ROOT / "manifest.json").exists() and not (ROOT / ".git").exists()
if LOCAL_ONLY:
    base = Path(os.environ.get("LOCALAPPDATA" if os.name == "nt" else "XDG_DATA_HOME",
                               Path.home() / ".local/share"))
    ROOT = base / "desktop-mods/agent-profile"
META = ROOT / "manifest.json"
BRANCH = os.environ.get("MODS_CONFIG_BRANCH", "")
if not BRANCH and (ROOT / ".git").exists():
    head = subprocess.run(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
                          cwd=ROOT, capture_output=True, text=True, timeout=5)
    BRANCH = head.stdout.strip().removeprefix("origin/")
BRANCH = BRANCH or "main"
if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._/-]*", BRANCH) or ".." in BRANCH:
    raise ValueError("Invalid personal settings branch")
PROFILE = json.loads(META.read_text(encoding="utf8")) if META.is_file() else {
    "version": 1, "hosts": {"local": {"host": socket.gethostname(), "label": "This device"}}, "agent": "codex"
}
HOSTS = {data["host"]: key for key, data in PROFILE["hosts"].items()}
LABELS = {key: data["label"] for key, data in PROFILE["hosts"].items()}
if (PROFILE.get("version") != 1 or not HOSTS or len(HOSTS) != len(LABELS)
        or len(set(LABELS.values())) != len(LABELS) or "shared" in LABELS
        or not all(re.fullmatch(r"[\w.-]{1,100}", key) for key in LABELS)):
    raise ValueError("Invalid personal device manifest")


class Agent(Protocol):
    def config_dir(self) -> Path: ...
    def binaries(self) -> dict[str, Path]: ...


class Codex:
    def __init__(self, home):
        self.home = home

    def config_dir(self):
        return Path(os.environ.get("CODEX_HOME", self.home / ".codex"))

    def binaries(self):
        candidates = {"CLI": self.home / ".local/bin/codex",
                      "Desktop app": Path("/usr/lib/chatgpt/resources/codex")}
        if os.name == "nt":
            candidates = {"CLI": Path(shutil.which("codex.exe") or self.home / ".local/bin/codex.exe")}
        return candidates


def agent(home) -> Agent:
    return {"codex": Codex}[PROFILE.get("agent", "codex")](home)


def start_backend(process, backend, args):
    process.start(sys.executable, [str(backend), *args])


def approval(manifest, source):
    """Hash sensitive inputs per tree. Routine model or tier edits need no new grant."""
    import hashlib
    protected = {}
    for name, section in [("shared", manifest["shared"]), *manifest["hosts"].items()]:
        protected[name] = {k: v for k, v in section.items() if k != "defaults"}
        protected[name]["defaults"] = {k: v for k, v in section.get("defaults", {}).items()
                                      if k in ("default_permissions", "approval_policy")}
    h = hashlib.sha256(json.dumps(protected, sort_keys=True).encode())
    for item in sorted((source / "skills").rglob("*")):
        if item.is_symlink():
            raise ValueError("Skill links outside the approved source are unsupported")
        if item.is_file():
            h.update(item.relative_to(source).as_posix().encode() + b"\0" + hashlib.sha256(item.read_bytes()).digest())
    return h.hexdigest()
