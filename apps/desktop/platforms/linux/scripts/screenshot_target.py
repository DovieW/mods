"""Target shared by the Print shortcut and Instant Menu."""

import os
from pathlib import Path

TARGETS = (
    ("monitor", "Monitor under pointer", "--current"),
    ("window", "Active window", "--activewindow"),
    ("all", "All monitors", None),
)


def preference_path():
    return (
        Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        / "mods/screenshot-target"
    )


def target():
    try:
        value = preference_path().read_text().strip()
    except OSError:
        value = ""
    return next((item for item in TARGETS if item[0] == value), TARGETS[0])


def select(value):
    path = preference_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value + "\n")
