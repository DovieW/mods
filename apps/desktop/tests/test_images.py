import os
import sys
from pathlib import Path
from unittest.mock import patch
import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
from PySide6.QtCore import QPoint, Qt, QSettings
from PySide6.QtGui import QImage, QColor
from PySide6.QtWidgets import QApplication
from desktop import Desktop
from editor import Document, Editor, export
from state import State
import image_source


def sample():
    image = QImage(320, 150, QImage.Format.Format_RGB32)
    image.fill(QColor("#187469"))
    image.setText("Comment", "private test metadata")
    return image


def test_flatten_and_redact(tmp_path):
    doc = Document(sample())
    doc.draw("Redact", QPoint(12, 10), QPoint(101, 71))
    output = tmp_path / "safe.png"
    export(doc.image, output)
    doc.undo()
    loaded = QImage(str(output))
    assert doc.image.pixelColor(60, 34).name() == "#187469"
    assert all(loaded.pixelColor(*point).name() == "#111111" for point in [(12, 10), (101, 71), (60, 34)])
    assert "Comment" not in loaded.textKeys()
    doc.redo()
    assert doc.image.pixelColor(60, 34).alpha() == 255
    assert loaded.pixelColor(11, 10).name() == "#187469"


def test_editor_transforms(qapp):
    editor = Editor(sample(), "redact")
    assert editor.canvas.tool == "Redact"
    doc = editor.document
    for tool in ("Rectangle", "Arrow", "Text", "Number", "Highlight", "Blur"):
        doc.draw(tool, QPoint(30, 20), QPoint(80, 80), "Hello")
    assert doc.number == 2
    doc.draw("Crop", QPoint(20, 20), QPoint(79, 99))
    assert (doc.image.width(), doc.image.height()) == (60, 80)
    doc.rotate()
    doc.resize(40, 30)
    doc.undo()
    assert doc.image.width() == 80
    with pytest.raises(ValueError):
        doc.resize(60000, 60000)


def test_palette_uses_one_snapshot_no_network_and_escape(qtbot, tmp_path, monkeypatch):
    import images
    desktop = Desktop(State(tmp_path / "data"))
    menu = desktop.images.palette
    qtbot.addWidget(menu)
    source = sample()
    monkeypatch.setattr(image_source, "current", lambda: (source, "Fixture"))
    with patch.object(images.ImageActions, "ai_action") as ai, patch.object(image_source, "history") as history:
        desktop.present("screenshot actions", [])
        source.fill(QColor("red"))
        assert desktop.images.image.pixelColor(1, 1).name() == "#187469"
        qtbot.keyClick(menu.list, Qt.Key.Key_Escape)
        assert not menu.isVisible()
        assert desktop.images.image.isNull()
        ai.assert_not_called()
        history.assert_not_called()


def test_history_after_text_and_keyboard_navigation(qtbot, tmp_path, monkeypatch):
    desktop = Desktop(State(tmp_path / "data"))
    menu = desktop.images.palette
    qtbot.addWidget(menu)
    monkeypatch.setattr(image_source, "current", lambda: (QImage(), ""))
    monkeypatch.setattr(image_source, "history", lambda: (sample(), "CopyQ fixture"))
    desktop.present("screenshot actions", [])
    qtbot.waitUntil(lambda: not desktop.images.image.isNull(), timeout=3000)
    assert "CopyQ fixture" in menu.summary.text()
    with patch.object(desktop.images, "perform") as operation:
        qtbot.keyClick(menu.list, Qt.Key.Key_C)
        operation.assert_called_once_with("crop")
        menu.query.setText("extract")
        qtbot.keyClick(menu.query, Qt.Key.Key_Return)
        assert operation.call_args.args == ("extract-text",)


def test_main_window_search_and_favorite(qtbot, tmp_path, monkeypatch):
    import catalog_window as module
    monkeypatch.setattr(module, "QSettings", lambda *args: QSettings(str(tmp_path / "settings.ini"), QSettings.Format.IniFormat))
    desktop = Desktop(State(tmp_path / "data"))
    desktop.present("home", [])
    window = desktop.window
    qtbot.addWidget(window)
    window.query.setText("Screenshot")
    window.favorite("screenshot-tools")
    window.nav.setCurrentRow(2)
    assert window.results.count() == 1
    assert "Screenshot Tools" in window.results.item(0).text()
    window.query.setText("missing-feature")
    assert window.results.count() == 0


def test_wayland_snapshot_beats_older_history_and_refuses_bad_pixels():
    current = sample()
    current.fill(QColor("magenta"))
    reader = patch.object(image_source, "image_path_helper")
    with reader as helper, patch.object(image_source, "history") as history:
        helper.return_value = {"read_wayland_image": lambda: image_source.encode(current)}
        picture, source, recovered = image_source.lookup(wayland=True)
        assert picture.pixelColor(5, 5) == QColor("magenta")
        assert source == "Clipboard image" and not recovered
        helper.return_value = {"read_wayland_image": lambda: b"invalid image"}
        with pytest.raises(ValueError, match="decode"):
            image_source.lookup(wayland=True)
        history.assert_not_called()
        history.return_value = (sample(), "CopyQ history")
        helper.return_value = {"read_wayland_image": lambda: None}
        picture, source, recovered = image_source.lookup(wayland=True)
        assert picture.pixelColor(5, 5) == QColor("#187469")
        assert source == "CopyQ history" and recovered


@pytest.mark.parametrize("action", ["ask", "ask-web", "extract-text", "translate"])
def test_history_preview_waits_for_explicit_ai_action(qtbot, tmp_path, monkeypatch, action):
    desktop = Desktop(State(tmp_path / "data"))
    menu = desktop.images.palette
    qtbot.addWidget(menu)
    monkeypatch.setattr(image_source, "current", lambda: (QImage(), ""))
    monkeypatch.setattr(image_source, "history", lambda: (sample(), "Recovered image"))
    with patch.object(desktop.images, "ai_action") as ai:
        desktop.present("screenshot " + action, [])
        qtbot.waitUntil(lambda: not desktop.images.image.isNull(), timeout=3000)
        assert menu.isVisible() and "Recovered image" in menu.summary.text()
        ai.assert_not_called()
        qtbot.keyClick(menu.list, Qt.Key.Key_T)
        ai.assert_called_once()


def test_pending_image_keeps_search_and_ignores_results_after_escape(qtbot, tmp_path, monkeypatch):
    desktop = Desktop(State(tmp_path / "data"))
    menu = desktop.images.palette
    qtbot.addWidget(menu)
    monkeypatch.setattr(image_source, "current", lambda: (QImage(), ""))
    with patch.object(desktop.images, "background") as worker:
        desktop.present("screenshot actions", [])
        ready = worker.call_args.args[1]
        menu.query.setText("crop")
        ready((sample(), "Clipboard image", False))
        assert menu.query.text() == "crop"
        assert "Crop" in menu.list.currentItem().text()
        desktop.present("screenshot actions", [])
        pending = worker.call_args.args[1]
        qtbot.keyClick(menu.query, Qt.Key.Key_Escape)
        pending((sample(), "Clipboard image", False))
        assert desktop.images.image.isNull() and not menu.isVisible()


def test_shortcut_while_loading_is_applied_once_to_the_live_image(qtbot, tmp_path, monkeypatch):
    desktop = Desktop(State(tmp_path / "data"))
    menu = desktop.images.palette
    qtbot.addWidget(menu)
    monkeypatch.setattr(image_source, "current", lambda: (QImage(), ""))
    with patch.object(desktop.images, "background") as worker, patch.object(desktop, "show") as show:
        desktop.present("screenshot actions", [])
        assert menu.list.isEnabled()
        qtbot.keyClick(menu.list, Qt.Key.Key_C)
        assert desktop.images.waiting == "crop"
        show.assert_not_called()
        ready = worker.call_args.args[1]
        ready((sample(), "Clipboard image", False))
        ready((sample(), "Clipboard image", False))
        show.assert_called_once()
        window = show.call_args.args[0]
        qtbot.addWidget(window)
        assert isinstance(window, Editor)
        assert window.canvas.tool == "Crop"
        assert not menu.isVisible()


def test_search_opens_screenshot_action_once_and_keeps_settings(qtbot, tmp_path, monkeypatch):
    import catalog_window as module
    monkeypatch.setattr(module, "QSettings", lambda *args: QSettings(str(tmp_path / "settings.ini"), QSettings.Format.IniFormat))
    desktop = Desktop(State(tmp_path / "data"))
    desktop.present("home", [])
    window = desktop.window
    qtbot.addWidget(window)
    window.query.setText("screenshot")
    results = window.results
    with patch.object(window, "run") as run:
        for i in range(results.count()):
            item = results.item(i)
            owner, action = item.data(Qt.ItemDataRole.UserRole)
            if owner != "screenshot-tools":
                continue
            results.scrollToItem(item)
            qtbot.mouseClick(results.viewport(), Qt.MouseButton.LeftButton, pos=results.visualItemRect(item).center())
            if action:
                run.assert_called_once_with(action)
                run.reset_mock()
            else:
                run.assert_not_called()
        results.setCurrentRow(0)
        results.setFocus()
        qtbot.keyClick(results, Qt.Key.Key_Return)
        run.assert_called_once_with(results.item(0).data(Qt.ItemDataRole.UserRole)[1])
