"""CopyQ owns history. Send scripts over stdin and keep private values out of argv and errors."""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from catalog import BIN

STATE = (
    Path(os.getenv("XDG_STATE_HOME", Path.home() / ".local/state"))
    / "dotfiles/copyq-talk/session"
)
UNITS = Path(os.getenv("XDG_CONFIG_HOME", Path.home() / ".config")) / "systemd/user"
ROUTE = UNITS / "dot-copyq-history.service.d/80-desktop-mods.conf"
OVERRIDE = "[Unit]\nRequires=dot-copyq.service\nAfter=dot-copyq.service\n[Service]\nExecStart=\nExecStart=%h/.local/bin/mods clipboard history\n"


def presenting():
    return STATE.exists() or any(
        (UNITS / (unit + ".service.d/91-copyq-presentation.conf")).exists()
        for unit in ("dot-copyq", "dot-copyq-history")
    )


def query(action, **params):
    if presenting():
        raise ValueError(
            "Presentation history is isolated. Use the CopyQ shortcut or restore normal history."
        )
    binary = BIN / "copyq"
    program = binary if binary.is_file() else shutil.which("copyq")
    if not program:
        raise ValueError("Install and start CopyQ to manage clipboard history.")
    script = Path(__file__).with_name("clipboard.js").read_text()
    result = subprocess.run(
        [program, "eval", "-"],
        timeout=10,
        capture_output=True,
        check=False,
        input=(
            "var request = "
            + json.dumps(dict(action=action, **params))
            + ";\n"
            + script
        ).encode(),
    )
    if result.returncode or presenting():
        raise ValueError(
            "CopyQ is unavailable or the session changed. Start CopyQ and try again."
        )
    response = json.loads(result.stdout)
    if "error" in response:
        raise ValueError(response["error"])
    return response


def save(options, image_mb, limit, titles, phrases):
    if not 1 <= image_mb <= 1024 or not 1 <= limit <= 100000:
        raise ValueError("Check the clipboard limits.")

    def lines(text):
        values = [v.strip().lower() for v in text.splitlines() if v.strip()]
        if len(values) > 100 or any(len(v) > 128 for v in values):
            raise ValueError("Use up to 100 exclusions of 128 characters each.")
        return values

    mime = options["clipboard_mime_size_limit"]
    rules = [
        rule for rule in mime.split(";") if rule and not rule.startswith("image/.*:")
    ]
    rules.insert(0, f"image/.*:{image_mb}M")
    return query(
        "save",
        options={
            **options,
            "maxitems": limit,
            "clipboard_mime_size_limit": ";".join(rules),
        },
        titles=lines(titles),
        phrases=lines(phrases),
    )


def image_limit(rules):
    found = re.search(r"(?:^|;)image/\.\*:(\d+)M(?:;|$)", rules)
    return int(found[1]) if found else 100


def check_route(enabled):
    if presenting():
        raise ValueError("Restore normal history before changing the shortcut.")
    if ROUTE.is_symlink() or (ROUTE.exists() and ROUTE.read_text() != OVERRIDE):
        raise ValueError("Another shortcut override exists. Check the CopyQ service.")
    if ROUTE.exists() == enabled:
        return
    if enabled and not (UNITS / "dot-copyq-history.service").exists():
        raise ValueError("Install the KDE CopyQ history shortcut first.")


def route(enabled):
    check_route(enabled)
    if ROUTE.exists() == enabled:
        return
    if enabled:
        ROUTE.parent.mkdir(parents=True, exist_ok=True)
        with ROUTE.open("x") as file:
            file.write(OVERRIDE)
    else:
        ROUTE.unlink()
    try:
        subprocess.run(
            ["systemctl", "--user", "daemon-reload"],
            check=True,
            timeout=12,
            capture_output=True,
        )
    except (OSError, subprocess.SubprocessError):
        if enabled:
            ROUTE.unlink()
        else:
            ROUTE.write_text(OVERRIDE)
        raise ValueError("Could not reload the KDE history shortcut.") from None
