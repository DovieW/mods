"""Session controller. The image palette can start before the catalog is loaded."""
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication as QApplication
from theme import apply_theme as apply_theme

from catalog import ACTIONS, SYSTEM
from state import State as State


class Desktop:
    def __init__(self, state):
        self.state = state
        apply_theme(state)
        self.window = None
        self.listener = None
        self.dialogs = set()
        from images import ImageActions
        self.images = ImageActions(self)

    def check(self, action):
        from main import ensure
        if action in ACTIONS:
            ensure(self.state, action)

    def show(self, widget):
        self.dialogs.add(widget)
        widget.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        widget.destroyed.connect(lambda *args: self.dialogs.discard(widget))
        widget.show()
        widget.raise_()
        widget.activateWindow()

    def present(self, action, args):
        try:
            self.check(action)
            if action == "background":
                if SYSTEM == "windows":
                    from window_drag import refresh
                    refresh(QApplication.instance(), self.state)
                return
            if action.startswith("screenshot "):
                self.images.open(action, args)
            elif action == "clipboard history":
                from clipboard_window import Picker
                existing = next((w for w in self.dialogs if isinstance(w, Picker)), None)
                if existing:
                    existing.close()
                else:
                    self.show(Picker())
            elif action == "quick transcription":
                from quick_transcription import QuickTranscription
                self.show(QuickTranscription(self.state))
            elif action == "ai settings":
                from providers import ProviderWindow
                self.show(ProviderWindow(self.state))
            else:
                if self.window is None:
                    from catalog_window import CatalogWindow
                    self.window = CatalogWindow(self)
                if action == "settings":
                    if SYSTEM == "windows" and self.listener:
                        self.listener.update()
                    self.window.open_settings(args[0] if args else None)
                self.window.showNormal()
                self.window.raise_()
                self.window.activateWindow()
        except (ValueError, OSError, RuntimeError) as exc:
            self.error(str(exc))

    def error(self, message):
        from PySide6.QtWidgets import QMessageBox
        box = QMessageBox(QMessageBox.Icon.Warning, "Desktop Mods", message)
        box.setTextFormat(Qt.TextFormat.PlainText)
        self.show(box)

    def report(self, title_text, text):
        from PySide6.QtWidgets import QDialog, QPlainTextEdit, QVBoxLayout
        from catalog_window import button
        box = QDialog()
        box.setWindowTitle(title_text)
        box.resize(660, 490)
        layout = QVBoxLayout(box)
        contents = QPlainTextEdit()
        contents.setReadOnly(True)
        contents.setPlainText(text)
        layout.addWidget(contents)
        layout.addWidget(button("Close", box.close))
        self.show(box)
