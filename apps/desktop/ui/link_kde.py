"""Per-user KDE associations. Restore only the entries we still own."""

import os
import subprocess
from pathlib import Path

from link_routing import KEY

ID = "io.github.doview.mods.chrome.desktop"
FIELDS = {
    scheme: [
        "--file",
        "mimeapps.list",
        "--group",
        "Default Applications",
        "--key",
        "x-scheme-handler/" + scheme,
    ]
    for scheme in ("http", "https")
}
FIELDS["Plasma"] = [
    "--file",
    "kdeglobals",
    "--group",
    "General",
    "--key",
    "BrowserApplication",
]
MARK = "# Managed by Desktop Mods Link Routing"


def run(*args):
    try:
        return subprocess.run(
            args, check=True, capture_output=True, text=True, timeout=10
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        raise ValueError(
            "Could not update KDE link handling. Check your Plasma installation."
        ) from None


def handlers():
    return {key: run("kreadconfig6", *field) for key, field in FIELDS.items()}


def entry():
    return (
        Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share")
        / "applications"
        / ID
    )


def launcher(path, profile):
    if any(c in str(path) for c in '\n\r"%$' + chr(92) + chr(96)):
        raise ValueError("Unsupported Chrome launcher path.")
    return f"""[Desktop Entry]
{MARK}
Type=Application
Name=Link Routing (Desktop Mods)
NoDisplay=true
Icon=google-chrome
Exec="{path}" "--profile-directory={profile}" %U
MimeType=x-scheme-handler/http;x-scheme-handler/https;
"""


def write(target, text):
    if target.is_symlink() or (target.exists() and MARK not in target.read_text()):
        raise ValueError("Another launcher already uses the Link Routing filename.")
    if text is None:
        target.unlink(missing_ok=True)
        return
    from tempfile import NamedTemporaryFile

    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=target.parent, delete=False) as stream:
        stream.write(text)
    os.replace(stream.name, target)


def update(values):
    for key, value in values.items():
        run("kwriteconfig6", *FIELDS[key], *([value] if value else ["--delete"]))
    run("kbuildsycoca6")
    after = handlers()
    if any(after[key] != value for key, value in values.items()):
        raise ValueError("Plasma did not accept the link settings.")


def install(state, path, profile):
    target = entry()
    before = handlers()
    old = state.get(KEY) or {}
    previous = {
        key: old.get("previous", {}).get(key, "")
        if value.split(";")[0] == ID
        else value
        for key, value in before.items()
    }
    original = target.read_text() if target.exists() else None
    write(target, launcher(path, profile))
    try:
        state.set(KEY, {"profile": profile, "previous": previous})
        update(dict.fromkeys(FIELDS, ID))
    except Exception:
        write(target, original)
        update(before)
        state.set(KEY, old)
        raise


def restore(state):
    previous = state.get(KEY)["previous"]
    owned = {
        k: previous[k] for k, value in handlers().items() if value.split(";")[0] == ID
    }
    if owned:
        update(owned)
    write(entry(), None)
    run("kbuildsycoca6")
    state.set(KEY, None)
