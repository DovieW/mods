import ctypes
import shutil
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import catalog
import drag_windows as win
import main
import window_drag as drag
from state import State


def test_catalog(tmp_path):
    assert "window-drag" in [m["id"] for m in catalog.search("altsnap")]
    assert main.command(["drag", "use", "alt"]) == ("drag use", ["alt"])
    state = State(tmp_path / "data")
    assert main.dispatch("drag use", ["alt"], state, True)["dry_run"]
    assert not state.root.exists()
    with pytest.raises(ValueError):
        drag.command(state, "drag use", ["unknown"])


@pytest.fixture
def kde(tmp_path, monkeypatch):
    if not shutil.which("kwriteconfig6") or sys.platform != "linux":
        pytest.skip("Plasma 6")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_DIRS", str(tmp_path))
    real = drag.run
    monkeypatch.setattr(drag, "run", lambda *a: "" if a[0] == "qdbus6" else real(*a))
    return State(tmp_path / "data")


def test_restore(kde):
    assert drag.status(kde)["modifier"] == "Meta"
    drag.write("CommandAll3", "Nothing")
    drag.write("CommandAll2", "Lower")
    drag.command(kde, "drag use", ["alt"])
    assert drag.status(kde)["resize"] == "Resize"
    assert drag.status(kde)["modifier"] == "Alt"
    drag.command(kde, "drag use", ["windows"])
    assert drag.status(kde)["modifier"] == "Meta"
    kde.toggle("window-drag", False)
    assert drag.bindings() == {
        "CommandAll1": None,
        "CommandAll3": "Nothing",
        "CommandAllKey": None,
    }
    assert drag.run("kreadconfig6", *drag.BASE, "--key", "CommandAll2") == "Lower"


def test_external_change(kde):
    drag.configure(kde, "Alt")
    drag.write("CommandAllKey", "Meta")
    assert drag.status(kde)["changed"]
    with pytest.raises(ValueError):
        drag.configure(kde, "Alt")
    drag.configure(kde, None)
    assert drag.bindings()["CommandAllKey"] == "Meta"


def test_rollback(kde, monkeypatch):
    monkeypatch.setattr(drag, "reload_kwin", Mock(side_effect=[ValueError, None]))
    with pytest.raises(ValueError):
        drag.configure(kde, "Alt")
    assert drag.bindings()["CommandAllKey"] is None
    assert not kde.get(drag.KEY)


def test_settings(kde, qtbot):
    from PySide6.QtWidgets import QComboBox, QPushButton, QVBoxLayout, QWidget

    window = QWidget()
    window.state = kde
    qtbot.addWidget(window)
    drag.render(window, QVBoxLayout(window))
    window.show()
    window.findChild(QComboBox).setCurrentIndex(1)
    use, restore = window.findChildren(QPushButton)
    use.click()
    assert drag.status(kde)["modifier"] == "Alt"
    restore.click()
    assert not drag.status(kde)["managed"]


def test_bounds():
    box = (-800, -100, 0, 500)
    assert win.bounds(box, (-700, 0), (-720, 15), False, (90, 50)) == (
        -820,
        -85,
        800,
        600,
    )
    assert win.bounds(box, (-700, 0), (60, 600), True, (90, 50)) == (-90, 450, 90, 50)
    assert win.bounds(box, (-10, 400), (10, 410), True, (90, 50)) == (
        -800,
        -100,
        820,
        610,
    )


@pytest.mark.parametrize("event", [0x201, 0x204])
def test_windows_gestures(event):
    listener = win.Listener.__new__(win.Listener)
    listener.modifier = "Alt"
    listener.drag = None
    u = listener.user = Mock()
    keys = set()
    u.GetAsyncKeyState.side_effect = lambda k: 0x8000 if k in keys else 0
    u.GetWindowLongW.return_value = 0x10000000
    u.GetSystemMetrics.return_value = 50

    def rect(hwnd, ptr):
        ctypes.memmove(
            ptr, ctypes.byref(win.w.RECT(0, 0, 500, 500)), ctypes.sizeof(win.w.RECT)
        )
        return True

    u.GetWindowRect.side_effect = rect
    start = win.w.POINT(400, 400)
    assert not listener.handle(event, start)
    keys.add(0x12)
    if event == 0x204:
        assert not listener.handle(event, start)
    u.GetWindowLongW.return_value |= 0x40000
    assert listener.handle(event, start)
    keys.add(1 if event == 0x201 else 2)
    assert listener.handle(0x200, win.w.POINT(450, 425))
    assert u.SetWindowPos.call_args.args[2:6] == (
        (50, 25, 500, 500) if event == 0x201 else (0, 0, 550, 525)
    )
    assert listener.handle(event + 1, start)
    assert not listener.drag
