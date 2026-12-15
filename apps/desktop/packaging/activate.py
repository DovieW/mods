"""Verify, stage and select the Linux package. No session changes in verify/check mode."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
HOME = Path.home()
LOCAL = HOME / ".local"
BASE = LOCAL / "lib/desktop-mods"
BIN = LOCAL / "bin"
SHARE = Path(os.getenv("XDG_DATA_HOME", LOCAL / "share"))
CONFIG = Path(os.getenv("XDG_CONFIG_HOME", HOME / ".config"))
UNITS = CONFIG / "systemd/user"
NATIVE = CONFIG / "google-chrome/NativeMessagingHosts/com.doview.browser_mods.json"
ALIASES = ("mods", "desktop-mods", "skpaste", "luna-ocr", "ai-customization", "dot-ai-customization")
RECEIVER = "desktop-mods.service"
UI = "mods-ui.service"


def need(condition, error):
    if not condition:
        raise ValueError(error)


def verify(root):
    files = json.loads((root / "manifest.json").read_text())
    info = json.loads((root / "release.json").read_text())
    need(re.fullmatch(r"\d+\.\d+\.\d+(-rc\.\d+)?", info["version"]) and
         re.fullmatch("[0-9a-f]{40}", info["revision"]), "Invalid release metadata")
    suffix = ".exe" if os.name == "nt" else ""
    need(all(n in files for n in ["release.json", "activate.py", "ui/main.py",
                                  *[n + suffix for n in ("mods", "desktop-mods", "browser-mods-ai", "screenshot-tools")]]),
         "Package is missing an executable")
    links = info.pop("links", {})
    need(info["platform"] == ("windows-x64" if os.name == "nt" else "kde-linux-x64"), "Wrong platform")
    known = set(files) | {"manifest.json"}
    for item in root.rglob("*"):
        need(os.name != 'nt' or not item.is_junction(), "Unexpected junction")
        name = item.relative_to(root).as_posix()
        if item.is_symlink():
            need(links.pop(name, None) == os.readlink(item) and item.resolve(strict=True).is_relative_to(root.resolve()),
                 "External or unverified link")
        elif not item.is_dir():
            need(item.is_file() and name in known, "Unexpected package member " + name)
    need(not links, "Missing runtime link")
    for name, expected in files.items():
        item = root / name
        need(not item.is_symlink() and item.resolve().is_relative_to(root.resolve()), "Unsafe package path")
        with item.open("rb") as stream:
            need(hashlib.file_digest(stream, "sha256").hexdigest() == expected, "Corrupt package file " + name)
    return info


def linux_references():
    # Palette and host processes can outlive multiple upgrades. Python apps
    # use the bundled interpreter, so /proc/exe covers them as well.
    for process in Path("/proc").glob("[0-9]*"):
        for entry in ("exe", "cwd"):
            try:
                yield Path(os.readlink(process / entry))
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                pass
    for folder in (BIN, UNITS, SHARE / "applications", LOCAL / "lib/kol-provider-bridge"):
        for link in folder.glob("*"):
            if link.is_symlink():
                yield link.resolve()


def prune(base, current, previous, native, references, *, dry_run=False):
    """Caller holds the install lock. Never infer the fallback from version order."""
    need(current != previous, "No separate rollback selection")
    for selected in (current, previous):
        need(selected.parent == base and selected.resolve() == selected, "Unsafe selection")
        verify(selected)
    protected = {current, previous, ROOT, *references}
    if os.name != "nt":
        # A skipped browser migration may leave the saved registration pinned
        # to a different version than the previous command selection.
        for saved in (base / "rollback-current").glob("file-*"):
            if saved.is_file() and saved.stat().st_size < 65536:
                data = saved.read_bytes()
                protected.update(d for d in base.iterdir() if os.fsencode(d) + b"/" in data)
    for manifest in (native, native.with_name("desktop-mods-browser-host.original.json")):
        if manifest.is_file():
            protected.add(Path(json.loads(manifest.read_text())["path"]).resolve())
    removed = []
    for folder in sorted(base.iterdir()):
        if not re.fullmatch(r"\d+\.\d+\.\d+(-rc\.\d+)?", folder.name):
            continue
        if folder.is_symlink() or folder.is_junction() or not folder.is_dir() or folder.resolve() != folder:
            continue
        if any(path.is_relative_to(folder) for path in protected):
            continue
        try:
            # A version-shaped name alone is never evidence of ownership.
            if verify(folder)["version"] != folder.name:
                continue
            if not dry_run:
                if os.name != "nt" and any(p.is_relative_to(folder) for p in linux_references()):
                    continue
                shutil.rmtree(folder)
            removed.append(folder.name)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return removed


def prune_linux(*, dry_run=False):
    prior = (BASE / "previous").resolve(strict=True)
    record = json.loads((BASE / "rollback-current/selection.json").read_text())
    need((BASE / record["previous"]).resolve(strict=True) == prior, "Rollback selection differs")
    return prune(BASE, route(), prior, NATIVE, linux_references(), dry_run=dry_run)


def prune_windows(references):
    base = Path(os.environ["LOCALAPPDATA"]) / "Desktop Mods/Programs"
    current = base / (base / "current.txt").read_text().strip()
    prior = base / (base / "previous.txt").read_text().strip()
    need(current == ROOT, "Selection changed")
    native = base.parents[1] / "Browser Mods/Helper" / NATIVE.name
    return prune(base, current, prior, native, (base / name for name in references))


def atomic_link(target, dest):
    dest.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    temp = dest.with_name("." + dest.name + "-" + uuid4().hex)
    temp.symlink_to(target)
    temp.replace(dest)


def property_of(unit, name):
    result = subprocess.run(["systemctl", "--user", "show", unit, "--property", name, "--value"],
                            timeout=10, capture_output=True, text=True)
    return result.stdout.strip() if not result.returncode else ""


def system(*args):
    subprocess.run(["systemctl", "--user", *args], check=True, timeout=40)


def owned(unit, prefix):
    pid = property_of(unit, "MainPID")
    return bool(pid.isdigit() and int(pid) and (Path("/proc") / pid / "exe").resolve().is_relative_to(prefix.resolve()))


def route():
    return (BASE / "current").resolve()


def change_paths(wsl=False):
    current = BASE / "current"
    result = {BIN / key: current / key for key in ALIASES}
    if not wsl:
        result.update({UNITS / unit: current / unit for unit in (UI, RECEIVER)})
        for filename in ("io.github.doview.mods.desktop", "io.github.doview.ai-customization.desktop"):
            result[SHARE / "applications" / filename] = current / filename
        for suffix in ["timer", "service"]:
            filename = "dot-ai-customization." + suffix
            result[UNITS / filename] = current / filename
        result[SHARE / "icons/hicolor/512x512/apps/io.github.doview.mods.png"] = current / "shared/design/brand/lifeops-soft-compass.png"
    return result


def save(paths, previous):
    backup = BASE / "rollback" / (str(int(time.time())) + "-" + uuid4().hex[:8])
    backup.mkdir(parents=True, mode=0o700)
    inventory = {}
    for path in paths:
        if path.is_symlink():
            target = path.resolve()
            if path.parent == BIN:
                authorized = [BASE, LOCAL / "share/dotfiles", HOME / "repos/dotfiles/scripts"]
                need(any(target.is_relative_to(prefix) for prefix in authorized), "Unmanaged launcher " + path.name)
            inventory[str(path)] = {"symlink": os.readlink(path)}
        elif path.exists():
            need(path.parent != BIN and path.is_file(), "Unmanaged launcher " + path.name)
            key = "file-" + str(len(inventory))
            shutil.copy2(path, backup / key)
            inventory[str(path)] = {"file": key}
        else:
            inventory[str(path)] = None
    (backup / "selection.json").write_text(json.dumps({"previous": previous, "paths": inventory}, indent=2))
    return backup


def restore(backup):
    record = json.loads((backup / "selection.json").read_text())
    if record["previous"]:
        atomic_link(record["previous"], BASE / "current")
    else:
        (BASE / "current").unlink(missing_ok=True)
    for name, item in record["paths"].items():
        path = Path(name)
        if item is None:
            path.unlink(missing_ok=True)
        elif "symlink" in item:
            atomic_link(item["symlink"], path)
        else:
            temp = path.with_name("." + uuid4().hex)
            shutil.copy2(backup / item["file"], temp)
            temp.replace(path)


def linux_install(args, info):
    import fcntl
    BASE.mkdir(parents=True, mode=0o700, exist_ok=True)
    lock = (BASE / ".installation.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    destination = BASE / info["version"]
    if destination.exists() and args.repair:
        # Preserve damaged bytes in place for investigation. Never overwrite a
        # running install, even if its directory has the expected version name.
        destination = BASE / (info["version"] + "-repair-" + uuid4().hex[:12])
    if not destination.exists():
        with tempfile.TemporaryDirectory(dir=BASE) as folder:
            stage = Path(folder) / "release"
            shutil.copytree(ROOT, stage, symlinks=True)
            verify(stage)
            stage.rename(destination)
    else:
        need(not destination.is_symlink() and verify(destination) == info and (destination / "manifest.json").read_bytes() == (ROOT / "manifest.json").read_bytes(),
             "Existing version differs. Preserve both releases and investigate before replacing it.")
    previous = os.readlink(BASE / "current") if (BASE / "current").is_symlink() else None
    old = route()
    connected = not args.wsl_companion and not args.offline and bool(property_of("default.target", "ActiveState"))
    start_ui = args.enable_palette or (not previous and connected and
                                       property_of("graphical-session.target", "ActiveState") == "active")
    running = []
    if connected:
        for unit in (RECEIVER, UI):
            if property_of(unit, "ActiveState") == "active":
                need(previous and owned(unit, old), "Unexpected active process for " + unit)
                running.append(unit)
    paths = change_paths(args.wsl_companion)
    if NATIVE.is_file() and args.migrate_browser:
        paths[NATIVE] = None
    backup = save(paths, previous)
    try:
        atomic_link(destination.name, BASE / "current")
        for path, target in paths.items():
            if target:
                atomic_link(target, path)
        if args.migrate_browser and NATIVE.exists():
            subprocess.run([destination / "desktop-mods", "browser-host", "migrate"], check=True, stdout=subprocess.DEVNULL)
        pending = []
        if connected:
            system("daemon-reload")
            if args.start:
                system("enable", RECEIVER)
                if RECEIVER not in running:
                    system("start", RECEIVER)
            if start_ui:
                system("enable", UI)
                if UI not in running:
                    system("start", UI)
            for unit in running:
                if owned(unit, destination):
                    continue
                if unit == UI:
                    # Never discard open editors, dialogs or unfinished operations.
                    if not (old / "mods").exists() or subprocess.run(
                            [old / "mods", "_can-restart"], timeout=6, capture_output=True).returncode:
                        pending.append(unit)
                        continue
                system("restart", unit)
            for unit in set(running + ([UI] if start_ui else []) + ([RECEIVER] if args.start else [])) - set(pending):
                for _ in range(40):
                    if property_of(unit, "ActiveState") == "active" and owned(unit, destination):
                        break
                    time.sleep(.1)
                else:
                    raise ValueError("Could not verify the active " + unit)
        if previous and old != destination and not args.repair:
            atomic_link(previous, BASE / "previous")
        if old != destination and not args.repair:
            atomic_link(backup.relative_to(BASE), BASE / "rollback-current")
        # Cleanup cannot turn a successful activation into a failed upgrade.
        pruned = []
        if previous and not pending and not args.repair:
            try:
                pruned = prune_linux()
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                pass
        return {**info, "pruned": pruned, "previous": previous, "pending_reopen": pending, "session_checked": connected,
                "backup": str(backup), "refreshed": [name for name in running if name not in pending and old != destination]}
    except Exception:
        restore(backup)
        if connected:
            system("daemon-reload")
            for unit in running:
                if owned(unit, destination) and old != destination:
                    system("restart", unit)
        raise


def rollback():
    backup = (BASE / "rollback-current").resolve()
    need(backup.is_relative_to(BASE / "rollback") and (backup / "selection.json").exists(), "Missing prior selection")
    record = json.loads((backup / "selection.json").read_text())
    need(record["previous"] and (BASE / record["previous"] / "desktop-mods").is_file(), "Prior release unavailable")
    running = [unit for unit in (RECEIVER, UI) if property_of(unit, "ActiveState") == "active"]
    for unit in running:
        need(owned(unit, route()), "Unexpected process owner")
    if UI in running:
        need(subprocess.run([route() / "mods", "_can-restart"], capture_output=True).returncode == 0,
             "Close open windows before rolling back.")
        system("stop", UI)
    restore(backup)
    if running:
        system("daemon-reload")
        for unit in running:
            if (UNITS / unit).is_file():
                system("restart", unit)
    return {"restored": record["previous"]}


def main():
    parser = argparse.ArgumentParser()
    for flag in ("verify", "check", "repair", "offline", "start", "enable-palette", "migrate-browser", "wsl-companion", "rollback"):
        parser.add_argument("--" + flag, action="store_true")
    if os.name == "nt":
        parser.add_argument("--prune-installed", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    if os.name == "nt" and args.prune_installed:
        import sys
        print(json.dumps(prune_windows(json.load(sys.stdin))))
        return
    info = verify(ROOT)
    if args.verify or args.check:
        result = {**info, "verified": True, "selected": route() == ROOT}
    elif args.rollback:
        result = rollback()
    else:
        result = linux_install(args, info)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
