"""Per-user screenshot preferences shared with the on-demand KDE cue."""

import json
import os
from pathlib import Path
import subprocess
import tempfile

STYLES = {
    "none": "None",
    "glow": "Edge glow",
    "check": "Checkmark",
    "label": "Label",
    "flash": "Flash",
}
CORNERS = {
    "top-right": "Top right",
    "top-left": "Top left",
    "bottom-right": "Bottom right",
    "bottom-left": "Bottom left",
}
EDGES = {
    "all": "All edges",
    "top": "Top",
    "left": "Left",
    "bottom": "Bottom",
    "right": "Right",
}
COLORS = {
    "#6BE6AA": "Mint",
    "#84BDFF": "Blue",
    "#FFCA70": "Amber",
    "#C4A4FF": "Violet",
    "#FFFFFF": "White",
}
TONES = {"tick": "Tick", "drop": "Drop", "chime": "Chime", "soft": "Soft pop"}
EVENTS = {
    "copied": "Image copied",
    "text": "Text copied",
    "attached": "Image attached",
    "captured": "Capture ready",
    "saved": "Image saved",
    "path": "Image path copied",
    "inserted": "Image path inserted",
}
DESKTOP_ID = "io.github.doview.mods.capture.desktop"


def path():
    return (
        Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        / "mods/screenshot-feedback.json"
    )


def choice(data, name, values, default):
    value = data.get(name)
    return value if isinstance(value, str) and value in values else default


def number(data, name, lo, hi, default):
    value = data.get(name)
    return value if type(value) is int and lo <= value <= hi else default


def normalize(raw):
    data = raw if isinstance(raw, dict) else {}
    prefs = data.get("styles")
    styles = {}
    for key in STYLES:
        row = prefs.get(key) if isinstance(prefs, dict) else {}
        row = row if isinstance(row, dict) else {}
        styles[key] = {
            "sound": row.get("sound") is True,
            "notification": row.get("notification") is True,
            "color": choice(row, "color", COLORS, next(iter(COLORS))),
            "corner": choice(row, "corner", CORNERS, "top-right"),
            "edge": choice(row, "edge", EDGES, "all"),
            "duration": number(
                row,
                "duration",
                100,
                500 if key == "flash" else 2000,
                {"flash": 150, "label": 900}.get(key, 450),
            ),
            "thickness": number(row, "thickness", 2, 24, 6),
            "size": number(row, "size", 24, 96, 44),
            "font": number(row, "font", 11, 28, 15),
            "detail": choice(row, "detail", ("short", "full"), "full"),
            "opacity": number(row, "opacity", 2, 20, 8),
        }
    message = data.get("message")
    return {
        "style": choice(data, "style", STYLES, "none"),
        "styles": styles,
        "tone": choice(data, "tone", TONES, "soft"),
        "volume": number(data, "volume", 1, 100, 30),
        "message": message[:120] if isinstance(message, str) else "",
        "reduced": data.get("reduced") is True,
    }


def load():
    try:
        return normalize(json.loads(path().read_text()))
    except (ValueError, OSError):
        return normalize({})


def save(data):
    file = path()
    file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=file.parent, mode="w", delete=False) as out:
        temp = Path(out.name)
        json.dump(normalize(data), out)
    try:
        temp.replace(file)
    finally:
        temp.unlink(missing_ok=True)


def registration():
    return (
        Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        / "applications"
        / DESKTOP_ID
    )


def entry():
    exe = Path.home() / ".local/lib/desktop-mods/current/mods-kde-capture"
    if any(ch in str(exe) for ch in '\n\r"\\`$%'):
        raise ValueError("Unsupported desktop launcher path")
    return (
        "[Desktop Entry]\nType=Application\nName=Desktop Mods Screenshot\n"
        f'Exec="{exe}" monitor\nNoDisplay=true\n'
        "X-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2\n"
    )


def registered():
    file = registration()
    try:
        return file.is_file() and not file.is_symlink() and file.read_text() == entry()
    except (OSError, ValueError):
        return False


def register(enable):
    file = registration()
    if file.is_symlink() or (file.exists() and not registered()):
        raise ValueError("Existing capture launcher is not managed by Desktop Mods.")
    if enable:
        exe = Path.home() / ".local/lib/desktop-mods/current/mods-kde-capture"
        if not os.access(exe, os.X_OK):
            raise ValueError("Install a Desktop Mods build with KDE capture first.")
        file.parent.mkdir(parents=True, exist_ok=True)
        if not file.exists():
            with file.open("x") as stream:
                stream.write(entry())
    else:
        file.unlink(missing_ok=True)
    subprocess.run(
        ["/usr/bin/kbuildsycoca6"], check=True, timeout=15, capture_output=True
    )


def region():
    if not registered() or not os.environ.get("WAYLAND_DISPLAY"):
        return None
    exe = Path(__file__).resolve().parents[1] / "mods-kde-capture"
    if not exe.is_file():
        return None
    result = subprocess.run([exe, "region"], capture_output=True, timeout=310)
    if result.returncode == 4:
        return b""
    if result.returncode in (3, 127):
        return None
    if result.returncode or not result.stdout.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("The selection could not be captured.")
    return result.stdout


def feedback(kind, preview=False):
    if os.name != "posix" or kind not in EVENTS or not path().is_file():
        return False
    script = (
        Path(__file__).resolve().parents[1]
        / "platforms/linux/scripts/screenshot-feedback"
    )
    try:
        subprocess.Popen(
            [script, kind] + (["--preview"] if preview else []),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return True
    except OSError:
        return False
