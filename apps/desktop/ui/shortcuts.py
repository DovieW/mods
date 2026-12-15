"""Global shortcuts. The KDE script can only open the local image palette."""
from __future__ import annotations
import os
import re
import subprocess
from catalog import SYSTEM

IDENTITY = ["kwin", "mods-image-actions", "KWin", "Image Actions"]
DEFAULT = "Meta+Alt+I"


def canonical(sequence):
    from PySide6.QtGui import QKeySequence
    key = QKeySequence.fromString(sequence)
    text = key.toString(QKeySequence.SequenceFormat.PortableText)
    if key.count() != 1 or not re.fullmatch(r"(?:(?:Meta|Alt|Shift|Ctrl)\+)+[A-Z0-9]", text):
        raise ValueError("Choose modifiers and a letter or digit, such as Meta+Alt+I.")
    return text, key[0].toCombined()


def kde(method, *args):
    result = subprocess.run(["gdbus", "call", "--session", "--dest", "org.kde.kglobalaccel",
                             "--object-path", "/kglobalaccel", "--method", "org.kde.KGlobalAccel." + method, *args],
                            capture_output=True, timeout=4, text=True)
    if result.returncode:
        raise ValueError("The live KDE shortcut registry is unavailable.")
    return result.stdout.strip()


def set_shortcut(state, sequence):
    name, code = canonical(sequence)
    if SYSTEM == "linux":
        assigned = kde("action", str(code))
        if assigned not in ("(@as [],)", "([],)" ) and "'mods-image-actions'" not in assigned:
            raise ValueError("Already assigned. Choose a different key combination.")
        reply = kde("setShortcut", repr(IDENTITY), repr([code]), "4")
        if str(code) not in reply or str(code) not in kde("shortcut", repr(IDENTITY)):
            raise ValueError("Register the Desktop Mods KWin integration first.")
    if SYSTEM == "windows":
        from windows import change_hotkey
        change_hotkey(name)
    state.set("shortcut", name)
    if SYSTEM == "windows":
        from activation import contact
        contact({"action":"settings", "args":["keyboard-shortcuts"]})
    return {"shortcut": name}


def install_listener(app, desktop):
    if os.getenv("QT_QPA_PLATFORM") in ("offscreen", "minimal"):
        return
    if SYSTEM == "windows":
        from windows import Hotkey
        return Hotkey(app, desktop)
    from PySide6.QtCore import ClassInfo, QObject, Slot
    from PySide6.QtDBus import QDBusConnection

    @ClassInfo(**{"D-Bus Interface": "io.github.doview.mods"})
    class Menu(QObject):
        @Slot()
        def imageActions(self):
            if desktop.state.enabled("screenshot-tools"):
                desktop.present("screenshot actions", [])

    listener = Menu(app)
    bus = QDBusConnection.sessionBus()
    if bus.registerService("io.github.doview.mods"):
        bus.registerObject("/Mods", listener, QDBusConnection.RegisterOption.ExportAllSlots)
    return listener
