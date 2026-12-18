"""Declarative Desktop Mods catalog, shared by the CLI and both GUI entry points."""
from __future__ import annotations
import json
import os
from pathlib import Path
import shutil
import sys

VERSION = os.getenv("MODS_VERSION", "0.3.4")
DESKTOP = Path(__file__).resolve().parents[1]
SHARED = DESKTOP / "shared" if (DESKTOP / "shared").exists() else DESKTOP.parents[1] / "shared"
SYSTEM = "windows" if os.name == "nt" else "linux" if sys.platform.startswith("linux") else sys.platform
PLATFORM = DESKTOP / "platforms" / SYSTEM
COMPONENTS = DESKTOP / ("components" if (DESKTOP / "components").is_dir() else "mods")
AI = COMPONENTS / "ai-customization/scripts"
SCRIPTS = PLATFORM / "scripts"
EXE = ".exe" if SYSTEM == "windows" else ""
HOST = next((path for path in [DESKTOP / ("desktop-mods" + EXE),
                             DESKTOP / ("target/debug/desktop-mods" + EXE)]
             if path.is_file()), DESKTOP / ("target/release/desktop-mods" + EXE))
BIN = Path.home() / ".local/bin"
DATA = json.loads((SHARED / "capabilities/desktop.json").read_text(encoding="utf-8"))
MODS = {row["id"]: row for row in DATA["mods"]}
ACTIONS = {action["id"]: (row["id"], action) for row in MODS.values() for action in row["actions"]}


def index(mod):
    return " ".join([mod["id"], mod["name"], mod["description"], mod["category"], *mod["keywords"],
                     *mod["settings"], *(item["id"] + " " + item["name"] for item in mod["actions"])]).casefold()


def search(query):
    tokens = query.casefold().split()
    return [row for row in MODS.values() if all(token in index(row) for token in tokens)]


def missing(mod, system=SYSTEM):
    if system not in mod["platforms"]:
        return ["Available on " + ", ".join(mod["platforms"])]
    problems = []
    for item in mod["requires"]:
        os_name, _, name = item.rpartition(":")
        if os_name and system != os_name:
            continue
        if name == "charge-helper":
            if not Path("/etc/dotfiles/charge-schedule.json").is_file():
                problems.append("Provision a supported battery helper using dotfiles.")
        elif not shutil.which(name) and not (BIN / name).is_file():
            problems.append(f"Install {name} to enable this integration.")
    return problems


def describe(mod, state):
    problems = missing(mod)
    return {**mod, "enabled": state.enabled(mod["id"]), "available": not problems,
            "favorite": mod["id"] in state.get("favorites", []), "remediation": problems}
