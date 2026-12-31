"""Two local window gestures. Installation never changes mouse settings."""

import sqlite3
import subprocess

from catalog import SYSTEM

KEY = "window-drag.local.v1"
FIELDS = {"CommandAllKey": "Meta", "CommandAll1": "Move", "CommandAll3": "Resize"}
BASE = ["--file", "kwinrc", "--group", "MouseBindings"]


def run(*args):
    try:
        return subprocess.run(
            args, capture_output=True, check=True, text=True, timeout=3
        ).stdout.rstrip("\n")
    except (OSError, subprocess.SubprocessError):
        raise ValueError("Check that KDE Plasma and KWin are running.") from None


def bindings():
    result = {}
    for key in FIELDS:
        raw = run("kreadconfig6", *BASE, "--key", key, "--default", "__unset__")
        result[key] = None if raw == "__unset__" else raw
    return result


def write(key, value):
    run(
        "kwriteconfig6",
        *BASE,
        "--key",
        key,
        *(["--delete"] if value is None else [value]),
    )


def reload_kwin():
    run("qdbus6", "org.kde.KWin", "/KWin", "org.kde.KWin.reconfigure")


def status(state):
    saved = state.get(KEY) or {}
    if SYSTEM == "windows":
        return {"modifier": saved.get("modifier"), "managed": bool(saved)}
    raw = bindings()
    effective = {k: v if v is not None else FIELDS[k] for k, v in raw.items()}
    return {
        "modifier": effective["CommandAllKey"],
        "move": effective["CommandAll1"],
        "resize": effective["CommandAll3"],
        "managed": bool(saved),
        "changed": any(raw[k] != v for k, v in saved.get("applied", {}).items()),
    }


def configure(state, modifier):
    if modifier not in (None, "Meta", "Alt"):
        raise ValueError("Choose alt or meta.")
    if modifier and not state.enabled("window-drag"):
        raise ValueError("Enable Window Drag first.")
    if SYSTEM == "windows":
        state.set(KEY, {"modifier": modifier} if modifier else {})
        from activation import activate, contact, request
        from PySide6.QtWidgets import QApplication

        app = QApplication.instance()
        if app is not None:
            refresh(app, state)
        elif modifier:
            activate("background", [])
        else:
            contact(request("background", []))
        return
    saved = state.get(KEY) or {}
    if not modifier and not saved:
        return
    before = bindings()
    owned = saved.get("applied", {})
    original = saved.get("original", {})
    if modifier:
        if any(before[k] != v for k, v in owned.items()):
            raise ValueError(
                "KDE settings changed. Restore first to keep those changes."
            )
        target = dict(FIELDS, CommandAllKey=modifier)
        for k, value in target.items():
            if k not in owned:
                original[k] = before[k]
            if original[k] is None and value == FIELDS[k]:
                target[k] = None
        applied = {k: v for k, v in target.items() if v != original[k]}
        new = {"original": original, "applied": applied} if applied else {}
    else:
        target = {k: original[k] for k, v in owned.items() if before[k] == v}
        new = {}
    updates = {k: v for k, v in target.items() if v != before[k]}
    if updates:
        run("qdbus6", "org.kde.KWin", "/KWin")
        try:
            for k, v in updates.items():
                write(k, v)
            if any(val != target[k] for k, val in bindings().items() if k in updates):
                raise ValueError("KDE did not accept the window bindings.")
            reload_kwin()
            state.set(KEY, new)
        except (OSError, ValueError, RuntimeError, sqlite3.Error):
            current = bindings()
            for k, v in updates.items():
                if current[k] == v:
                    write(k, before[k])
            reload_kwin()
            raise
    else:
        state.set(KEY, new)


def command(state, name, args):
    if (
        name == "drag use"
        and len(args) == 1
        and args[0].lower() in ("alt", "meta", "windows")
    ):
        configure(state, "Alt" if args[0].lower() == "alt" else "Meta")
    elif name == "drag restore" and not args:
        configure(state, None)
    elif name != "drag status" or args:
        raise ValueError("Use mods drag status, drag use alt|meta, or drag restore.")
    return status(state)


def refresh(app, state):
    key = (state.get(KEY) or {}).get("modifier")
    if not state.enabled("window-drag") or key not in ("Alt", "Meta"):
        key = None
    if not hasattr(app, "window_drag"):
        if not key:
            return
        from drag_windows import Listener

        app.window_drag = Listener()
        app.aboutToQuit.connect(app.window_drag.stop)
    app.window_drag.update(key)


def render(window, page):
    from catalog_window import button, label, title
    from PySide6.QtWidgets import QComboBox

    page.addWidget(title("Hold a key and drag anywhere in a window", 1.05))
    page.addWidget(label("Left button moves the window. Right button resizes it."))
    choice = QComboBox()
    choice.setAccessibleName("Window drag key")
    choice.addItem("Meta / Windows", "Meta")
    choice.addItem("Alt", "Alt")
    page.addWidget(choice)
    note = label("")
    page.addWidget(note)
    if SYSTEM == "linux":
        page.addWidget(
            label(
                "KDE also uses this key for middle-click and wheel actions. "
                "The bindings stay active when Desktop Mods closes."
            )
        )
    else:
        page.addWidget(
            label(
                "Works while the tray runs. Use normal, non-elevated windows. "
                "Turn off competing AltSnap gestures first."
            )
        )

    def update():
        info = status(window.state)
        key = info["modifier"]
        choice.setCurrentIndex(max(0, choice.findData(key)))
        restore.setEnabled(info["managed"])
        if SYSTEM == "linux":
            text = f"KDE uses {key}. Left button · {info['move']}   Right button · {info['resize']}"
            if info["changed"]:
                text += "\nSettings changed elsewhere. Restore keeps those changes."
        else:
            text = f"Selected key · {key}" if key else "Window Drag is off."
        note.setText(text)

    def perform(key):
        try:
            configure(window.state, key)
            update()
        except (OSError, ValueError, sqlite3.Error) as error:
            note.setText(str(error))

    page.addWidget(button("Use selected key", lambda: perform(choice.currentData())))
    restore = button(
        "Restore KDE settings" if SYSTEM == "linux" else "Turn off",
        lambda: perform(None),
    )
    page.addWidget(restore)
    page.addStretch()
    try:
        update()
    except (OSError, ValueError, sqlite3.Error) as error:
        note.setText(str(error))
