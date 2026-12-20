"""Desktop bindings for the local actions SDK. No bundle value becomes an executable or argument."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import signal
import threading
import subprocess
import sys
import time
import uuid

from catalog import ACTIONS, MODS, SYSTEM, describe
import personal
from routine_files import MANAGED, SDK, activate, active, publications, sdk, sources

COMMANDS = {
    "actions list": "List typed actions across the apps",
    "actions info": "Describe one action, including parameters and requirements",
    "routines preview": "Preview ID or a file, including nested steps",
    "routines run": "Run an active local desktop routine by ID",
    "routines enable": "Enable a routine on this desktop",
    "routines disable": "Disable a routine on this desktop",
    "routines trust": "Approve a checked publisher fingerprint on this device",
    "routines disconnect": "Forget the local publisher and stop sharing",
    "routines add": "Add one local action as a named routine",
    "routines remove": "Remove one locally created routine",
    "routines share": "Approve signed routine delivery to an existing device or profile",
    "routines unshare": "Stop sharing routine revisions with a device or profile",
    "routines share-vault": "Deliver signed Obsidian routines to a local vault with the plugin installed",
    "routines unshare-vault": "Stop updating a local Obsidian vault",
    "routines deliver": "Publish the active revision to previously approved destinations",
}
BINDINGS = {
    "connectivity.open": "connectivity open", "audio.status": "audio status",
    "audio.settings": "audio settings", "screenshot.capture": "screenshot capture",
    "screenshot.actions": "screenshot actions", "clipboard.history": "clipboard history",
}
KOL = {"kol.start": "start", "kol.stop": "stop", "kol.cancel": "cancel", "kol.status": "status"}


def availability(state, spec):
    if spec["platform"] != "desktop":
        return "other-app"
    if not state.enabled("routines"):
        return "disabled"
    if spec["id"] in KOL:
        return "ready" if shutil.which("kol") else "install-kol"
    owner = ACTIONS[BINDINGS[spec["id"]]][0]
    if not state.enabled(owner):
        return "disabled"
    if SYSTEM not in MODS[owner]["platforms"]:
        return "unsupported"
    if not describe(MODS[owner], state)["available"]:
        return "setup"
    return "ready"


def library(state):
    merged = active(state, "desktop")
    default = json.loads((SDK / "examples/clipboard.json").read_bytes())
    merged.setdefault(default["id"], default)
    return sdk.validate([*merged.values(), *state.get("routines.local", [])], "desktop")


def status(state):
    active_batch = state.get(MANAGED, {})
    result = {"enabled": state.enabled("routines"), "revision": active_batch.get("revision"),
              "vaults": list(state.get("routines.obsidian", {})),
              "publisher": active_batch.get("publisher"), "access": state.get("routines.sharing", {}),
              "status": "local" if not active_batch else "current"}
    try:
        candidate = publications(personal.ROOT)
        if candidate and candidate != active_batch:
            result.update(status="review", candidate=candidate["publisher"], incoming=candidate["revision"])
        if not candidate and active_batch:
            result["status"] = "offline"
    except (OSError, ValueError):
        result["status"] = "invalid"
    return result


def details(state, index, key):
    sdk.require(key in index, "Unknown routine")
    item = index[key]
    steps = sdk.preview(index, key)
    inactive = set(state.get("routines.disabled", []))
    enabled = state.enabled("routines") and key not in inactive and not any(step.get("call") in inactive for step in steps)
    requires = set()
    for step in steps:
        if "action" in step:
            spec = sdk.CATALOG[step["action"]]
            step["availability"] = availability(state, spec)
            requires.update(spec["requires"])
    return {**item, "steps": steps, "enabled": enabled, "requires": sorted(requires)}


def execute(state, spec, seconds, cancel):
    name = spec["id"]
    ready = availability(state, spec)
    if name == "kol.status" and ready == "install-kol":
        return {"available": False, "recording": False}
    if ready != "ready":
        raise sdk.Failed("not-allowed" if ready == "disabled" else ready)
    args = ([shutil.which("kol"), "recording", KOL[name], "--json"] if name in KOL else
            [sys.executable, "-I", "-B", str(Path(__file__).with_name("main.py")), *BINDINGS[name].split()])
    if cancel.is_set():
        raise sdk.Failed("cancelled")
    if name in ("audio.settings", "connectivity.open"):
        # These commands own a window until the user closes it. Hand off once and
        # report an immediate launch failure without timing out the open window.
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            if process.wait(timeout=min(seconds / 2, .35)):
                raise sdk.Failed("unavailable")
        except subprocess.TimeoutExpired:
            threading.Thread(target=process.wait, daemon=True).start()
        return {}
    deadline = time.monotonic() + seconds
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if name in KOL else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as process:
        try:
            while True:
                if cancel.is_set():
                    raise sdk.Failed("cancelled")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise sdk.Failed("timeout")
                try:
                    stdout, _ = process.communicate(timeout=min(remaining, .12))
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
        if process.returncode:
            raise sdk.Failed("unavailable")
        if name in KOL:
            response = json.loads(stdout)
            if response.get("ok") is not True:
                raise sdk.Failed("unavailable")
            if name == "kol.status":
                return {"available": True, "recording": response["data"]["recording"]}
        return {}


def run(state, key, inputs, cancel=None):
    index = library(state)
    plan = details(state, index, key)
    sdk.require(plan["enabled"], "Enable the routine and any called routines first.")
    dependencies = {key, *(step["call"] for step in plan["steps"] if "call" in step)}
    def invoke(spec, _values, timeout, event):
        if dependencies.intersection(state.get("routines.disabled", [])):
            raise sdk.Failed("not-allowed")
        return execute(state, spec, timeout, event)
    result = sdk.run(list(index.values()), "desktop", key, invoke, inputs=inputs, cancelled=cancel)
    result["at"] = int(time.time())
    with state.transaction() as db:
        row = db.execute("SELECT value FROM preferences WHERE name='routines.history'").fetchone()
        history = json.loads(row[0]) if row else []
        db.execute("INSERT OR REPLACE INTO preferences VALUES ('routines.history',?)",
                   (json.dumps([result, *history[:199]]),))
    return result


def draft(file=None):
    source = sources(personal.ROOT)
    if file:
        from action_bundle import load
        path = Path(file)
        sdk.require(path.is_file() and path.stat().st_size <= 262144, "Choose a routine JSON file.")
        item = load(path.read_bytes())
        sdk.require(isinstance(item, dict) and item.get("platform") in sdk.PLATFORMS
                    and sdk.name(item.get("id")), "Invalid draft identity")
        platform = item["platform"]
        source[platform][item["id"]] = item
        sdk.validate(list(source[platform].values()), platform)
        return source, item
    return source, None


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(self.format_usage().strip())


def command(name, args, state, dry=False):
    tool, verb = name.split()
    parser = Parser(prog="mods " + name, add_help=False, allow_abbrev=False)
    parser.add_argument("values", nargs="*")
    parser.add_argument("--platform", choices=sdk.PLATFORMS)
    parser.add_argument("--inputs", default="{}")
    opts = parser.parse_intermixed_args(args)
    values = opts.values
    if tool == "actions":
        sdk.require(len(values) == (1 if verb == "info" else 0), "Use actions info ID or actions list")
        actions = [{**spec, "availability": availability(state, spec)} for key, spec in sdk.CATALOG.items()
                   if (not opts.platform or spec["platform"] == opts.platform) and (not values or key == values[0])]
        if verb == "info":
            sdk.require(actions, "Unknown action")
            return actions[0]
        return actions
    if verb == "validate":
        sdk.require(len(values) <= 1, "Use routines validate [file]")
        data, item = draft(values[0] if values else None)
        return {"valid": True, "platforms": {k: len(v) for k, v in data.items()},
                "id": item["id"] if item else None}
    if verb == "preview":
        sdk.require(len(values) == 1, "Use routines preview ID or FILE")
        key = values[0]
        source, item = draft(key if key.endswith(".json") else None)
        if item:
            return details(state, source[item["platform"]], item["id"])
        matches = [group for platform, group in source.items() if key in group and opts.platform in (None, platform)]
        sdk.require(len(matches) <= 1, "Select the app with --platform")
        if matches:
            return {**details(state, matches[0], key), "source": "draft"}
        for platform in ([opts.platform] if opts.platform else sdk.PLATFORMS):
            index = library(state) if platform == "desktop" else active(state, platform)
            if key in index:
                return {**details(state, index, key), "source": "active"}
        raise ValueError("Unknown routine")
    if verb in ("list", "history", "status", "disconnect", "deliver"):
        sdk.require(not values, "Unexpected arguments")
    if verb == "list":
        index = library(state) if opts.platform in (None, "desktop") else active(state, opts.platform)
        return [details(state, index, key) for key in index]
    if verb == "history":
        return state.get("routines.history", [])
    if verb == "status":
        return status(state)
    if verb not in ("disconnect", "deliver"):
        sdk.require(len(values) == (2 if verb == "add" else 1), "Supply a target ID")
    if verb == "run":
        sdk.require(opts.platform in (None, "desktop"), "Run in the owning app.")
        inputs = json.loads(opts.inputs)
        if dry:
            return details(state, library(state), values[0])
        if threading.current_thread() is not threading.main_thread():
            return run(state, values[0], inputs)
        cancelled = threading.Event()
        prior = signal.signal(signal.SIGINT, lambda *_: cancelled.set())
        try:
            return run(state, values[0], inputs, cancel=cancelled)
        finally:
            signal.signal(signal.SIGINT, prior)
    if dry:
        return {"action": name, "dry_run": True}
    if verb == "trust":
        return activate(state, personal.ROOT, values[0])
    if verb == "disconnect":
        from routine_delivery import disconnect
        return disconnect(state)
    if verb in ("share-vault", "unshare-vault"):
        from routine_delivery import vault_access
        return vault_access(state, values[0], verb == "share-vault")
    if verb in ("share", "unshare", "deliver"):
        from routine_delivery import change_access, send_approved
        return send_approved(state) if verb == "deliver" else change_access(state, values[0], verb == "share")
    if verb == "add":
        name, action = values
        key = "local-" + str(uuid.uuid4())
        item = {"id": key, "name": name, "platform": "desktop", "version": 1, "steps": [{"action": action}]}
        sdk.validate([*library(state).values(), item], "desktop")
        state.set("routines.local", [*state.get("routines.local", []), item])
        return item
    key = values[0]
    sdk.require(key in library(state), "Unknown desktop routine")
    if verb == "remove":
        items = state.get("routines.local", [])
        sdk.require(any(item["id"] == key for item in items), "Edit the managed source for this routine.")
        state.set("routines.local", [item for item in items if item["id"] != key])
        return {"removed": key}
    sdk.require(verb in ("disable", "enable"), "Unknown operation")
    state.move("routines.disabled", key, verb == "enable")
    return {"id": key, "enabled": verb == "enable"}
