"""Local selection only. The OS hands web links directly to Chrome."""

import json
import os
import re
import subprocess
from pathlib import Path

from catalog import SYSTEM

KEY = "link-routing.choice"
TEST = "https://example.com/"


def chrome():
    if SYSTEM == "windows":
        roots = [
            Path(os.environ[key])
            for key in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)")
            if os.environ.get(key)
        ]
        paths = [root / "Google/Chrome/Application/chrome.exe" for root in roots]
        data = Path(os.environ["LOCALAPPDATA"]) / "Google/Chrome/User Data"
    else:
        paths = [
            Path.home() / ".local/bin/google-chrome-stable",
            Path("/usr/bin/google-chrome-stable"),
            Path("/usr/bin/google-chrome"),
            Path("/opt/google/chrome/google-chrome"),
        ]
        data = (
            Path(
                os.getenv("CHROME_CONFIG_HOME")
                or os.getenv("XDG_CONFIG_HOME")
                or Path.home() / ".config"
            )
            / "google-chrome"
        )
    for path in paths:
        if path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
            return path, data
    raise ValueError("Install Google Chrome first.")


def profiles(root):
    try:
        cache = json.loads((root / "Local State").read_text(encoding="utf8"))[
            "profile"
        ]["info_cache"]
        if not isinstance(cache, dict):
            raise TypeError
    except (OSError, KeyError, TypeError, ValueError):
        raise ValueError("Open Chrome and create a profile first.") from None
    result = {}
    for key, item in cache.items():
        if (
            not re.fullmatch(r"Default|Profile [0-9]+", key)
            or not isinstance(item, dict)
            or item.get("is_ephemeral")
            or item.get("is_omitted")
            or not (root / key / "Preferences").is_file()
        ):
            continue
        name = item.get("name")
        result[key] = (
            name
            if isinstance(name, str) and name.strip() and name.isprintable()
            else key
        )
    return result


def adapter():
    if SYSTEM == "windows":
        import link_windows as backend
    else:
        import link_kde as backend
    return backend


def apply(state, profile):
    path, data = chrome()
    if profile not in profiles(data):
        raise ValueError("Choose an existing Chrome profile.")
    adapter().install(state, path, profile)


def restore(state):
    if state.get(KEY):
        adapter().restore(state)


def test_link():
    if SYSTEM == "windows":
        os.startfile(TEST)
    else:
        subprocess.Popen(["xdg-open", TEST], start_new_session=True)


def command(state, name, args):
    if name == "links use" and len(args) == 1:
        apply(state, args[0])
    elif args:
        raise ValueError('Use mods links use "Profile 1" or mods links status.')
    elif name == "links restore":
        restore(state)
    elif name == "links test":
        test_link()
        return {"opened": TEST}
    elif name != "links status":
        raise ValueError("Choose a profile directory from mods links status.")
    choice = state.get(KEY, {}) or {}
    backend = adapter()
    current = backend.handlers()
    return {
        "profile": choice.get("profile"),
        "handlers": current,
        "active": all(
            current[key].split(";")[0].casefold() == backend.ID.casefold()
            for key in ("http", "https")
        ),
        "profiles": profiles(chrome()[1]),
    }
