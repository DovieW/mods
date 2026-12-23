"""Build a relocatable per-platform desktop release from native binaries and locked sources."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import tomllib
import zipfile
from trim import trim
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "packaging"
SHARED = ROOT.parents[1] / "shared"
BROWSER = ROOT.parent / "browser"
OCR = ROOT / "mods/screenshot-tools"
WINDOWS = os.name == "nt"
EXE = ".exe" if WINDOWS else ""
PY = "runtime/python.exe" if WINDOWS else "runtime/bin/python3"
PYTHON = "3.14.11"
IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", "tests", "battery_collect.py", ".pytest_cache", ".git*", "node_modules", ".venv", "dist", ".ruff_cache")


def run(*args, cwd=ROOT, env=None):
    subprocess.run(list(map(str, args)), cwd=cwd, env=env, check=True)


def copy(root, path):
    source = ROOT / path
    dest = root / path.replace("mods/", "components/", 1)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        shutil.copytree(source, dest, ignore=IGNORE)
    else:
        shutil.copy2(source, dest)


def runtime(root):
    with tempfile.TemporaryDirectory(dir=root.parent) as folder:
        run("uv", "python", "install", "--no-registry", "--no-bin", "--install-dir", folder, PYTHON)
        [python] = [item for item in Path(folder).glob(f"cpython-{PYTHON}-*") if item.is_dir() and not item.is_symlink()]
        shutil.move(python, root / "runtime")
    run("uv", "pip", "install", "--python", root / PY, "--break-system-packages",
        "--require-hashes", "--no-build", "--link-mode", "copy", "-r", PACK / "runtime.lock")
    # Retain replaceable libraries and their licenses. Regenerate bytecode with relative paths.
    trim(root / "runtime", WINDOWS)
    for item in (root / "runtime").rglob("__pycache__"):
        shutil.rmtree(item)
    for item in (root / "runtime").rglob("*"):
        if item.is_symlink() and not item.resolve().is_relative_to(root.resolve()):
            raise ValueError(f"External runtime link {item.name}")
    # Avoid parsing the standard library and UI on every CLI or palette launch.
    run(root / PY, "-I", "-B", "-m", "compileall", "-q", "-j", "4",
        "--invalidation-mode", "checked-hash", "-x", r".*\.tmpl\.py$", "-s", root, "-p", ".",
        root / "runtime", root / "ui", root / "components/ai-customization/scripts", cwd=root)
    run(root / PY, "-I", "-B", "-c", "import PySide6.QtWidgets, PySide6.QtNetwork, PIL, tiktoken, yaml, cryptography")


def build(root):
    root.mkdir(parents=True)
    for name in ("mods", "desktop-mods"):
        shutil.copy2(ROOT / "target/release" / (name + EXE), root)
        if not WINDOWS:
            run("strip", "--strip-unneeded", root / name)
    if WINDOWS:
        shutil.copy2(ROOT / "target/release/mods-gui.exe", root)
    for name in ["ui", "mods/ai-customization", "mods/safe-keystroke-paste/src",
                 "mods/safe-keystroke-paste/LICENSE", "mods/screenshot-tools/LICENSE", "LICENSE", "README.md"]:
        copy(root, name)
    if not WINDOWS:
        copy(root, "platforms/linux")
        run(PACK / "build-capture", (root / "mods-kde-capture").resolve())
    for folder in ("capabilities", "design/brand", "design/icons"):
        shutil.copytree(SHARED / folder, root / "shared" / folder)
    actions = root / "shared/actions"
    for relative in ("catalog.json", "examples/clipboard.json", "python/mods_actions.py", "python/action_bundle.py"):
        (actions / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(SHARED / "actions" / relative, actions / relative)
    shutil.copy2(SHARED / "LICENSE", root / "shared")
    for path in (["install.ps1"] if WINDOWS else ["install.sh", "desktop-mods.service", "mods-ui.service",
                                                   "io.github.doview.mods.desktop", "register-kde.py",
                                                   "io.github.doview.ai-customization.desktop",
                                                   "dot-ai-customization.service", "dot-ai-customization.timer"]):
        shutil.copy2(PACK / path, root)
    for path in ["NOTICES.md", "runtime.lock", "activate.py", "GPL-3", "LGPL-3"]:
        shutil.copy2(PACK / path, root)
    # Preserve the two command names, with a single embedded runtime.
    shutil.copy2(root / ("mods" + EXE), root / ("screenshot-tools" + EXE))
    run("bun", PACK / "compile-companion.ts", root / ("browser-mods-ai" + EXE))
    for source, name in [(BROWSER / "node_modules/openai/LICENSE", "OpenAI-LICENSE.txt"),
                         (BROWSER / "node_modules/playwright-core/LICENSE", "Playwright-LICENSE.txt"),
                         (BROWSER / "node_modules/playwright-core/NOTICE", "Playwright-NOTICE.txt"),
                         (BROWSER / "node_modules/playwright-core/ThirdPartyNotices.txt", "Playwright-ThirdPartyNotices.txt"),
                         (BROWSER / "node_modules/ws/LICENSE", "ws-LICENSE.txt"),
                         (BROWSER / "node_modules/@doview/kol-speech/LICENSE", "Kol-speech-LICENSE.txt"),
                         (OCR / "node_modules/openai/LICENSE", "screenshot-OpenAI-LICENSE.txt"),
                         (OCR / "node_modules/zod/LICENSE", "zod-LICENSE.txt")]:
        shutil.copy2(source, root / name)
    if WINDOWS:
        from PIL import Image
        with Image.open(root / "shared/design/brand/lifeops-soft-compass.png") as icon:
            icon.save(root / "mods.ico", sizes=[(n,n) for n in (16,24,32,48,64,128,256)])
    else:
        for filename, command in (("skpaste", "_skpaste"), ("luna-ocr", "_ocr"),
                                   ("ai-customization", "ai open"), ("dot-ai-customization", "_ai")):
            script = root / filename
            script.write_text('#!/bin/sh\nexec "$HOME/.local/lib/desktop-mods/current/mods" ' + command + ' "$@"\n')
            script.chmod(0o755)
    runtime(root)
    version = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
    ref = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip()
    metadata = {"version": version, "revision": ref, "python": PYTHON,
                "platform": "windows-x64" if WINDOWS else "kde-linux-x64"}
    metadata["links"] = {p.relative_to(root).as_posix(): os.readlink(p)
                         for p in root.rglob("*") if p.is_symlink()}
    (root / "release.json").write_text(json.dumps(metadata, indent=2) + "\n")
    manifest = {}
    for path in sorted(root.rglob("*")):
        if path.is_file() and not path.is_symlink():
            with path.open("rb") as stream:
                manifest[path.relative_to(root).as_posix()] = hashlib.file_digest(stream, "sha256").hexdigest()
    (root / "manifest.json").write_text(json.dumps(manifest, sort_keys=True, indent=2) + "\n")
    verify(root)


def verify(root):
    manifest = json.loads((root / "manifest.json").read_text())
    for name, wanted in manifest.items():
        src = root / name
        if not src.resolve().is_relative_to(root.resolve()):
            raise ValueError("Invalid package member")
        with src.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != wanted:
                raise ValueError(f"Corrupt package member {name}")
    with tempfile.TemporaryDirectory() as folder:
        env = dict(os.environ, HOME=folder, USERPROFILE=folder, LOCALAPPDATA=folder,
                   XDG_DATA_HOME=folder, XDG_CONFIG_HOME=folder, XDG_STATE_HOME=folder, QT_QPA_PLATFORM="offscreen")
        cmds = [("desktop-mods", "--desktop-version"), ("desktop-mods", "--version"), ("mods", "--version"),
                ("mods", "search", "clipboard", "--json"), ("screenshot-tools", "version")]
        for name, *args in cmds:
            subprocess.run([root / (name + EXE), *args], check=True, env=env, cwd=folder, stdout=subprocess.DEVNULL)
        # Exercise the other dispatch path without real credentials or network.
        message = b'{"apiKey":"","request":{}}'
        reply = subprocess.run([root / ("browser-mods-ai" + EXE)], check=True, env=env, cwd=folder,
                               input=len(message).to_bytes(4, "little") + message,
                               stdout=subprocess.PIPE, timeout=15).stdout
        if (int.from_bytes(reply[:4], "little") != len(reply) - 4
                or json.loads(reply[4:]) != {"ok": False, "code": "key_invalid"}):
            raise ValueError("Invalid browser companion response")
        # A native action must start without a provider, a browser or network.
        # Closing stdin immediately cancels the pending operation.
        action = subprocess.run(
            [root / ("browser-mods-ai" + EXE), "--desktop-browser-actions"],
            input=b"", stdout=subprocess.PIPE, cwd=folder, env=env, check=True, timeout=15,
        ).stdout
        for expected in ({"event": "ready", "protocol": 1}, {"event": "done", "ok": False}):
            size = int.from_bytes(action[:4], "little")
            if not 0 < size <= len(action) - 4 or json.loads(action[4:4 + size]) != expected:
                raise ValueError("Invalid Playwright companion handshake")
            action = action[4 + size:]
        if action:
            raise ValueError("Unexpected Playwright companion response")
        if (root / ("screenshot-tools" + EXE)).stat().st_size > 5 * 1024**2:
            raise ValueError("Expected a small Screenshot Tools launcher")
        run(root / PY, "-I", "-B", "-c",
            "import sys;sys.path.insert(0,'ui');from desktop import *;app=QApplication([]);"
            "d=Desktop(State());d.present('home',[]);app.processEvents();assert d.window.isVisible()",
            cwd=root, env=env)
        run(root / PY, "-I", "-B", "activate.py", "--verify", cwd=root, env=env)


def archive(root, directory):
    directory.mkdir(parents=True, exist_ok=True)
    if WINDOWS:
        dest = directory / "desktop-mods-windows-x64.zip"
        with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as output:
            for item in sorted(root.rglob("*")):
                if item.is_file():
                    output.write(item, item.relative_to(root))
    else:
        dest = directory / "desktop-mods-kde-linux-x64.tar.gz"
        with tarfile.open(dest, "w:gz", compresslevel=6) as output:
            output.add(root, arcname=".")
    print(f"Built {dest.name} ({dest.stat().st_size:,} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=ROOT / "dist", type=Path)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    root = args.output.resolve()
    if args.verify:
        verify(root)
    else:
        build(root)
    if args.archive:
        archive(root, args.archive)
