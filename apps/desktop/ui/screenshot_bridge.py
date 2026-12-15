"""Native capture and grant checks for the compatible screenshot command."""
from __future__ import annotations

import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from state import State
import providers


def check(state, provider):
    if not state.enabled("screenshot-tools"):
        return False
    permitted = {m["provider"] for m in providers.catalog(state).values() if "vision" in m["tasks"]}
    return provider in permitted and providers.allowed(state, provider, "screenshot-tools")


def main(args):
    state = State()
    if len(args) == 2 and args[0] == "check":
        return 0 if check(state, args[1]) else 1
    if os.name != "nt" or args not in (["capture"], ["copy"]) or not state.enabled("screenshot-tools"):
        return 1
    from PySide6.QtWidgets import QApplication
    app = QApplication(["Screenshot Tools"])
    if args == ["copy"]:
        from ctypes import windll
        text = sys.stdin.buffer.read().decode("utf8")
        if text:
            app.clipboard().setText(text)
            app.processEvents()
            if windll.ole32.OleFlushClipboard() < 0:
                return 1
        return 0
    from PySide6.QtGui import QCursor
    from image_source import encode
    from windows import Region
    screen = app.screenAt(QCursor.pos()) or app.primaryScreen()
    if screen is None:
        return 1
    result = []
    picker = Region(screen, result.append)
    picker.exec()
    if result:
        sys.stdout.buffer.write(encode(result[0][0]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
