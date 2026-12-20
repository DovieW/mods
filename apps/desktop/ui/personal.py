"""Versioned personal configuration. No Git identity is required for the rest of Mods."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(os.getenv("MODS_CONFIG_HOME", Path.home() / "repos/mods-config")).expanduser().resolve()
from catalog import AI as AI_SCRIPTS
AI = AI_SCRIPTS / "ai-customization"
SENSITIVE = re.compile(r"(^|[_-])(password|token|key|api_?key|client_?secret|authorization|credentials?|cookie|pairing|grant|clipboard|history|transcript|screenshot|logs?)([_-]|$)", re.I)
from routine_files import PATH, PUBLICATION, PUBLISHED

ALLOWED = re.compile(r"(?:" + PATH + "|" + PUBLICATION + r"|(?:\.gitignore|README\.md|manifest\.json|ai/preferences\.json|ai/skills/[a-zA-Z0-9_-]+/(?:SKILL\.md|agents/openai\.yaml)|(?:preferences/(?:shared|platforms|devices)|collections|profiles|shortcuts)/[a-zA-Z0-9_.-]+\.json))")
REVISION = re.compile(r"[0-9a-f]{7,64}")
MISSING = object()


class ConfigError(ValueError):
    pass


def git(*args, root=None, check=True):
    run = subprocess.run(["git", "--no-optional-locks", *args], cwd=root or ROOT,
                         capture_output=True, text=True, encoding="utf-8",
                         env=dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never"),
                         timeout=90)
    if check and run.returncode:
        raise ConfigError(f"Git {args[0]} failed. Review the checkout, connectivity and signing agent.")
    return run.stdout if not run.returncode else None


def branch():
    ref = git("symbolic-ref", "--short", "refs/remotes/origin/HEAD", check=False)
    name = os.getenv("MODS_CONFIG_BRANCH") or (ref and ref.strip().removeprefix("origin/")) or "main"
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./_-]*", name) or ".." in name:
        raise ConfigError("Invalid personal settings branch.")
    return name


def safe(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if SENSITIVE.search(key):
                raise ConfigError("Keep credentials, grants and private content outside preferences.")
            safe(item)
    elif isinstance(value, list):
        for item in value:
            safe(item)
    elif isinstance(value, str) and re.search(r"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|sk-[a-z]+-)[a-zA-Z0-9_-]{20,}|https?://[^/\s]+:[^/\s]+@", value):
        raise ConfigError("A setting looks like a secret.")


def validate(root, names):
    for name in names:
        if not ALLOWED.fullmatch(name):
            raise ConfigError("Unrecognized configuration path. Review the file list.")
        path = root / name
        if (path.is_symlink() or path.resolve() != path or not path.is_file()
                or path.stat().st_size > 512_000):
            raise ConfigError(f"Unsafe or oversized source {name}.")
        data = path.read_text(encoding="utf-8")
        if name.startswith(PUBLISHED):
            continue
        if name.endswith(".json"):
            obj = json.loads(data)
            if not isinstance(obj, dict) or obj.get("version", obj.get("schema_version")) != 1:
                raise ConfigError(f"Unsupported configuration format in {name}.")
            safe(obj)
        else:
            safe(data)
    if (root / "routines").exists():
        from routine_files import sources, publications
        sources(root)
        publications(root)
    result = subprocess.run([sys.executable, str(AI), "preview"], cwd=root,
                            env=dict(os.environ, MODS_CONFIG_HOME=str(root)),
                            input=(root / "ai/preferences.json").read_bytes(),
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=15)
    if result.returncode:
        raise ConfigError("The device or agent manifest did not pass validation.")


def combine(base, local, remote):
    """Three-way merge with atomic lists and distinct missing and null values."""
    if base == local:
        return remote
    if base == remote or local == remote:
        return local
    if all(isinstance(v, dict) or v is MISSING for v in (base, local, remote)):
        if base is not MISSING and (local is MISSING or remote is MISSING):
            raise ConfigError("A deletion conflicts with a new edit.")
        a, b, c = ({} if v is MISSING else v for v in (base, local, remote))
        result = {}
        for key in sorted(a.keys() | b.keys() | c.keys()):
            value = combine(a.get(key, MISSING), b.get(key, MISSING), c.get(key, MISSING))
            if value is not MISSING:
                result[key] = value
        return result
    raise ConfigError("An incoming edit overlaps a local change. Both versions are still available.")


def changed():
    names = git("diff", "--name-only", "--no-renames", "-z", "HEAD").split("\0")
    names += git("ls-files", "--others", "--exclude-standard", "-z").split("\0")
    return sorted(set(filter(None, names)))


def status():
    if not (ROOT / ".git").exists():
        return {"configured": False, "mode": "device", "guidance": "Use device preferences or select a private checkout."}
    upstream = "origin/" + branch()
    return {"configured": True, "mode": "personal", "branch": branch(),
            "revision": git("rev-parse", "HEAD").strip(), "changes": changed(),
            "incoming": (git("diff", "--name-only", "HEAD", upstream, check=False) or "").splitlines()}


def prior(revision):
    if not REVISION.fullmatch(revision or ""):
        raise ConfigError("Choose the revision from mods config history.")
    commit = git("rev-parse", "--verify", revision + "^{commit}").strip()
    if git("merge-base", "--is-ancestor", commit, "HEAD", check=False) is None:
        raise ConfigError("Only revisions from this checkout's history can be restored.")
    return commit


def _candidate(root, changes, remote):
    for name in changes:
        if not ALLOWED.fullmatch(name):
            raise ConfigError("An unexpected file is present. Review your changes first.")
        original = ROOT / name
        if original.is_symlink() or original.resolve() != original:
            raise ConfigError("Cannot publish links in personal settings.")
        desired = original.read_text(encoding="utf8") if original.is_file() else MISSING
        def get(ref):
            raw = git("show", f"{ref}:{name}", check=False)
            return MISSING if raw is None else raw
        before = get("HEAD")
        after = get(remote)
        if name.endswith(".json") and after != before:
            result = combine(*(json.loads(v) if v is not MISSING else v for v in (before, desired, after)))
            if result is not MISSING:
                result = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
        else:
            result = combine(before, desired, after)
        target = root / name
        if target.is_symlink() or target.resolve() != target:
            raise ConfigError("Unsafe incoming file.")
        if result is MISSING:
            target.unlink(missing_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(result, encoding="utf-8")
    git("add", "-A", "--", *changes, root=root)
    validate(root, git("ls-files", root=root).splitlines())
    publisher = None
    if any(name.startswith("routines/") for name in changes):
        from routine_files import generate
        publisher = generate(root)
        git("add", "--", PUBLISHED, root=root)
    git("diff", "--cached", "--check", root=root)
    scan = subprocess.run(["gitleaks", "git", "--staged", "--redact", "--no-banner"], cwd=root,
                          capture_output=True, timeout=30)
    if scan.returncode:
        raise ConfigError("Configuration rejected by the secret scanner.")
    return publisher


def publish(message):
    changes = changed()
    if not changes:
        raise ConfigError("No configuration changes to publish.")
    if any(name.startswith(PUBLISHED) for name in changes):
        raise ConfigError("Edit routine sources only. Publications are generated during review.")
    ref = branch()
    remote = "origin/" + ref
    if git("branch", "--show-current").strip() != ref or git("diff", "--cached", "--name-only"):
        raise ConfigError("Use the personal branch with no staged edits.")
    url = git("remote", "get-url", "--push", "--all", "origin").strip()
    if url != git("remote", "get-url", "origin").strip():
        raise ConfigError("Review the personal repository fetch and push destinations.")
    match = re.fullmatch(r"(?:git@github.com:|https://github.com/)([\w-]+/[\w.-]+?)(?:\.git)?", url)
    if not match or subprocess.run(["gh", "api", "--hostname", "github.com", "repos/" + match[1], "--jq", ".private"],
                                  capture_output=True, text=True, timeout=15).stdout.strip() != "true":
        raise ConfigError("Private repository ownership could not be verified. Changes remain local.")
    git("fetch", "--no-tags", "origin", ref)
    if git("merge-base", "--is-ancestor", "HEAD", remote, check=False) is None:
        raise ConfigError("Local commits diverged. Review the history before publishing.")
    head = git("rev-parse", "HEAD")
    snapshot = {n: (ROOT / n).read_bytes() if (ROOT / n).is_file() else None for n in changes}
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder).resolve() / "candidate"
        git("worktree", "add", "--quiet", "--detach", str(root), remote)
        try:
            publisher = _candidate(root, changes, remote)
            if git("diff", "--cached", "--name-only", root=root):
                git("-c", "commit.gpgsign=true", "commit", "-m", message, root=root)
                git("push", "--no-follow-tags", "origin", f"HEAD:refs/heads/{ref}", root=root)
            revision = git("rev-parse", "HEAD", root=root).strip()
        finally:
            git("worktree", "remove", "--force", str(root))
    if head != git("rev-parse", "HEAD") or changes != changed() or any(
            (path.read_bytes() if path.is_file() else None) != snapshot[n] for n in changes if (path := ROOT / n)):
        return {"revision": revision, "checkout": "new edits preserved, review before syncing"}
    # A private stash retains the original edits even if the fast-forward fails.
    git("stash", "push", "--include-untracked", "-m", "Mods pre-publication backup", "--", *changes)
    git("merge", "--ff-only", revision)
    result = {"revision": revision, "checkout": "updated"}
    if publisher is not None:
        from routine_files import update_after_config
        update_after_config(result, ROOT, publisher)
    return result


def operate(action, *, revision=None, message=None, dry_run=False):
    state = status()
    if action == "status":
        return state
    if not state["configured"]:
        raise ConfigError(state["guidance"])
    if action == "history":
        return {"revisions": [dict(zip(("revision", "date", "summary"), row.split("\t", 2)))
                             for row in git("log", "-100", "--format=%H%x09%aI%x09%s").splitlines()]}
    if action == "restore":
        if state["changes"]:
            raise ConfigError("Keep the current edits safe before restoring a revision.")
        ref = prior(revision)
        # Restoring authoring files must publish a *new* revision. Never rewind signed snapshots.
        names = [name for name in git("diff", "--no-renames","--name-only", "HEAD", ref).splitlines()
                 if not name.startswith(PUBLISHED)]
        if any(not ALLOWED.fullmatch(name) for name in names):
            raise ConfigError("Unrecognized paths in the selected revision.")
        if not dry_run and names:
            git("restore", f"--source={ref}", "--worktree", "--", *names)
        return {"revision": ref, "changes": names, "dry_run": dry_run, "activation": "pending review"}
    if action == "publish":
        if any(name.startswith(PUBLISHED) for name in state["changes"]):
            raise ConfigError("Edit routine sources only. Published files are generated.")
        validate(ROOT, set(git("ls-files").splitlines() + state["changes"]) - set(
            git("ls-files", "--deleted").splitlines()))
        if dry_run:
            return {**state, "dry_run": True}
        return publish(message or "Update reviewed Mods settings")
    if action == "sync":
        if state["changes"]:
            raise ConfigError("Publish or save local edits first.")
        if not dry_run:
            git("fetch", "--no-tags", "origin", state["branch"])
            git("merge", "--ff-only", "origin/" + state["branch"])
        result = {**status(), "dry_run": dry_run, "activation": "review changes with mods ai preview"}
        if not dry_run and (ROOT / PUBLISHED).is_dir():
            from routine_files import update_after_config
            update_after_config(result, ROOT)
        return result
    raise ConfigError("Unknown personal configuration command.")
