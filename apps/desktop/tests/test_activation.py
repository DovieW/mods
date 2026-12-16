import json
from pathlib import Path
import sys
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
from activation import verify
from shortcuts import canonical, set_shortcut
from state import State


def test_only_local_display_requests():
    def message(name, token="secret", args=None):
        return json.dumps({"token": token, "action": name, "args": args or []}).encode()
    assert verify(message("screenshot actions"), "secret")["args"] == []
    for invalid in [message("home", "wrong"), message("devices trust"), message("ai apply"),
                    message("screenshot actions", args=["--command", "something"]), b"x" * 8193]:
        with pytest.raises(ValueError):
            verify(invalid, "secret")


def test_conflict_preserves_settings(tmp_path, monkeypatch):
    state = State(tmp_path / "settings")
    monkeypatch.setattr("shortcuts.SYSTEM", "linux")
    monkeypatch.setattr("shortcuts.kde", lambda *_: "(['another-app', 'keyboard'],)")
    with pytest.raises(ValueError, match="assigned"):
        set_shortcut(state, "Meta+Alt+I")
    assert not state.root.exists()
    with pytest.raises(ValueError):
        canonical("I")


def test_resident_tray(tmp_path):
    import os
    import subprocess

    subprocess.run([sys.executable, "-c", """
from types import SimpleNamespace
from PySide6.QtWidgets import QApplication, QSystemTrayIcon, QWidget
from PySide6.QtGui import QIcon, QPixmap
from tray import install_tray
app = QApplication([])
app.setQuitOnLastWindowClosed(False)
app.setWindowIcon(QIcon(QPixmap(24, 24)))
calls = []
tray, menu = install_tray(app, SimpleNamespace(present=lambda action, args: calls.append((action, args))))
window = QWidget()
window.show()
window.close()
app.processEvents()
assert tray.isVisible() and not tray.icon().isNull()
assert tray.contextMenu() is menu
tray.activated.emit(QSystemTrayIcon.ActivationReason.Context)
assert not calls
tray.activated.emit(QSystemTrayIcon.ActivationReason.Trigger)
for action in menu.actions():
    action.trigger()
assert calls == [(name, []) for name in ("home", "home", "screenshot actions", "quick transcription", "ai settings", "settings")]
app.aboutToQuit.emit()
assert not tray.isVisible()
"""], cwd=Path(__file__).resolve().parents[1] / "ui",
                   env={**os.environ, "QT_QPA_PLATFORM": "offscreen", "HOME": str(tmp_path)},
                   check=True, timeout=15)
