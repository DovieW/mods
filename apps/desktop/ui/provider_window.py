"""Manage service accounts. Configure the shared transcription default."""

from PySide6.QtCore import QObject, QRunnable, QThreadPool, Signal, Qt, QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QFormLayout,
    QHBoxLayout,
    QInputDialog,
    QLineEdit,
    QMessageBox,
    QVBoxLayout,
    QWidget,
    QScrollArea,
    QListWidget,
)
from catalog_window import button, label, title
import accounts
import providers as api
import vault


def row(layout, *widgets):
    line = QHBoxLayout()
    for w in widgets:
        if w is None:
            line.addStretch()
        else:
            line.addWidget(w)
    layout.addLayout(line)


def primary(text, action):
    b = button(text, action)
    b.setProperty("primary", True)
    return b


class Signals(QObject):
    done = Signal(object)


class Job(QRunnable):
    def __init__(self, fn, callback):
        super().__init__()
        self.fn = fn
        self.signals = Signals()
        self.signals.done.connect(callback, Qt.QueuedConnection)

    def run(self):
        try:
            result = self.fn()
        except Exception as exc:
            result = getattr(exc, "code", None) or -1
        self.signals.done.emit(result)


class Editor(QDialog):
    def __init__(self, parent, existing=None):
        super().__init__(parent)
        self.host = parent
        self.key = existing
        self.cfg = parent.items.get(existing, {})
        self.setWindowTitle("Edit provider" if existing else "Add provider")
        self.resize(530, 470)
        box = QVBoxLayout(self)
        form = QFormLayout()
        box.addLayout(form)
        self.kind = QComboBox()
        for key, name in accounts.TYPES.items():
            self.kind.addItem(name, key)
        self.kind.setCurrentIndex(self.kind.findData(self.cfg.get("kind", "custom")))
        self.kind.setEnabled(not existing)
        self.name = QLineEdit(self.cfg.get("name", ""))
        self.base = QLineEdit(self.cfg.get("base", ""))
        self.base.setPlaceholderText("http://localhost:1234/v1")
        self.protocol = QComboBox()
        self.protocol.addItem("Chat Completions", "chat")
        self.protocol.addItem("Responses", "responses")
        self.protocol.setCurrentIndex(
            self.protocol.findData(self.cfg.get("protocol", "chat"))
        )
        self.local = QCheckBox("Local server without a key")
        self.local.setChecked(self.cfg.get("keyless", False))
        for text, w in (
            ("Provider type", self.kind),
            ("Display name", self.name),
            ("Base URL", self.base),
            ("Text protocol", self.protocol),
            ("", self.local),
        ):
            form.addRow(text, w)
        self.kind.currentIndexChanged.connect(self.update_kind)
        self.update_kind()
        box.addWidget(
            label(
                "Changing the address or protocol requires a new key and permissions."
            )
        )
        box.addWidget(title("Additional models", 1.05))
        self.models = dict(self.cfg.get("models", {}))
        self.list = QListWidget()
        box.addWidget(self.list)
        self.list.currentRowChanged.connect(self.select)
        self.model = QComboBox()
        self.model.setEditable(True)
        self.model.addItems(parent.discovered.get(existing, []))
        self.model.setCurrentIndex(-1)
        self.model.lineEdit().setPlaceholderText("Enter or select a model ID")
        box.addWidget(self.model)
        self.caps = {c: QCheckBox(c) for c in accounts.CAPS}
        row(box, *self.caps.values())
        row(
            box,
            button("Add or update model", self.add),
            button("Remove model", self.drop),
            None,
        )
        self.error = label("")
        box.addWidget(self.error)
        row(
            box,
            None,
            button("Cancel", self.reject),
            primary("Save provider", self.save),
        )
        self.render()

    def update_kind(self):
        preset = accounts.defaults().get(self.kind.currentData())
        for w in (self.base, self.protocol, self.local):
            w.setEnabled(not preset)
        if preset:
            self.base.setText(preset["base"])
            self.protocol.setCurrentIndex(self.protocol.findData(preset["protocol"]))
            self.local.setChecked(False)
        elif not self.key:
            self.base.clear()

    def render(self):
        self.list.clear()
        for model, caps in self.models.items():
            self.list.addItem(model + "   ·   " + ", ".join(caps))

    def select(self, i):
        if i >= 0:
            name = list(self.models)[i]
            self.model.setCurrentText(name)
            for c, w in self.caps.items():
                w.setChecked(c in self.models[name])

    def add(self):
        name = self.model.currentText().strip()
        caps = [c for c, w in self.caps.items() if w.isChecked()]
        if not name or not caps:
            self.error.setText("Enter a model ID and select its capabilities.")
            return False
        self.models[name] = caps
        self.model.setCurrentIndex(-1)
        self.model.clearEditText()
        self.error.clear()
        self.render()
        return True

    def drop(self):
        if self.list.currentRow() >= 0:
            self.models.pop(list(self.models)[self.list.currentRow()])
            self.model.clearEditText()
            self.render()

    def save(self):
        if self.model.currentText().strip() and not self.add():
            return
        try:
            self.key = accounts.save(
                self.host.state,
                dict(
                    name=self.name.text().strip(),
                    kind=self.kind.currentData(),
                    base=self.base.text(),
                    protocol=self.protocol.currentData(),
                    keyless=self.local.isChecked(),
                    models=self.models,
                ),
                self.key,
            )
        except ValueError as exc:
            self.error.setText(str(exc))
            return
        self.accept()


class Providers(QDialog):
    def __init__(self, state):
        super().__init__()
        self.state = state
        self.discovered = {}
        self.setWindowTitle("AI Providers · Desktop Mods")
        self.resize(700, 610)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(22, 18, 22, 18)
        layout.setSpacing(12)
        row(
            layout,
            title("AI Providers"),
            None,
            primary("Add Provider", lambda: self.edit(None)),
        )

        def quick():
            from quick_transcription import QuickTranscription

            QuickTranscription(self.state).exec()

        layout.itemAt(0).layout().insertWidget(1, button("Quick Transcription", quick))
        self.keys = QComboBox()
        self.keys.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
        self.keys.setMinimumContentsLength(14)
        self.keys.setAccessibleName("Provider account")
        row(
            layout,
            self.keys,
            button("Edit", lambda: self.edit(self.keys.currentData())),
            button("Remove", self.remove),
        )
        layout.itemAt(1).layout().setStretch(0, 1)
        area = QScrollArea()
        area.setWidgetResizable(True)
        content = QWidget()
        area.setWidget(content)
        layout.addWidget(area)
        box = QVBoxLayout(content)
        box.setContentsMargins(2, 5, 10, 5)
        box.setSpacing(7)
        self.summary = label("")
        box.addWidget(self.summary)
        self.enter_key = button("Set key", self.enter)
        self.get_key = button("Get API key ↗", self.link)
        self.test = button("Test connection", self.check)
        self.models = button("Discover models", lambda: self.check(True))
        row(box, self.enter_key, self.get_key, self.test, self.models, None)
        self.default_model = QComboBox()
        self.default_model.setAccessibleName("Default transcription model")
        self.apply_model = button("Set transcription default", self.set_transcription)
        row(box, self.default_model, self.apply_model, None)
        self.status = label("")
        self.status.setObjectName("muted")
        box.addWidget(self.status)
        self.status.setMaximumHeight(42)
        box.addWidget(label("Connected apps can use configured providers. Requests may incur charges."))
        box.addStretch()
        row(layout, None, button("Done", self.accept))
        self.keys.currentIndexChanged.connect(self.refresh)
        self.reload()

    def reload(self, selected=None):
        self.items = accounts.load(self.state)
        self.keys.blockSignals(True)
        self.keys.clear()
        for key, cfg in self.items.items():
            self.keys.addItem(cfg["name"], key)
        if selected in self.items:
            self.keys.setCurrentIndex(self.keys.findData(selected))
        self.keys.blockSignals(False)
        self.refresh()

    def edit(self, key):
        editor = Editor(self, key)
        if editor.exec():
            self.reload(editor.key)

    def set_transcription(self):
        from speech import choices

        alias = self.default_model.currentData()
        if any(r["alias"] == alias for r in choices(self.state, False)):
            self.state.set("ai.default.transcription", alias)
            self.refresh()
            self.status.setText("Transcription default saved.")
            self.status.show()

    def refresh(self):
        key = self.keys.currentData()
        cfg = self.items.get(key)
        self.status.clear()
        self.status.hide()
        from speech import LIVE, status

        self.default_model.clear()
        if cfg and self.state.enabled("ai-providers"):
            routes = status(self.state, False)
            for route in routes["choices"]:
                if key == route["account"]:
                    text = route["model"]
                    if route["kind"] in LIVE:
                        text += " · live only"
                    if route == routes["default"]:
                        text += " · default"
                    self.default_model.addItem(text, route["alias"])
                    if route == routes["default"]:
                        self.default_model.setCurrentIndex(
                            self.default_model.count() - 1
                        )
        for field in (self.default_model, self.apply_model):
            field.setVisible(bool(self.default_model.count()))
        for w in (
            self.test,
            self.models,
            self.enter_key,
            self.get_key,
        ):
            w.setEnabled(bool(cfg))
        if not cfg:
            self.summary.setText("Add a provider to get started.")
            return
        saved = vault.location(key).is_file()
        self.enter_key.setText("Replace key" if saved else "Set key")
        self.enter_key.setVisible(not cfg["keyless"])
        self.test.setVisible(cfg["kind"] not in LIVE)
        self.models.setVisible(cfg["kind"] not in LIVE)
        self.get_key.setVisible(cfg["kind"] in accounts.LINKS and not saved)
        info = (
            "Local · No key required"
            if cfg["keyless"]
            else "Encrypted key saved"
            if saved
            else "Set an API key to connect"
        )
        self.summary.setText(
            accounts.TYPES[cfg["kind"]] + "   ·   " + info + "\n" + cfg["base"]
        )

    def link(self):
        QDesktopServices.openUrl(
            QUrl(accounts.LINKS[self.items[self.keys.currentData()]["kind"]])
        )

    def enter(self):
        key = self.keys.currentData()
        value, ok = QInputDialog.getText(
            self, "Save credential", self.keys.currentText(), QLineEdit.Password
        )
        if ok:
            try:
                vault.store(key, value)
                self.refresh()
            except (OSError, ValueError):
                self.status.show()
                self.status.setText(
                    "Could not save the key. Check the system credential store."
                )

    def remove(self):
        key = self.keys.currentData()
        if (
            key
            and QMessageBox.question(
                self,
                "Remove provider",
                "Delete this credential and revoke all access?",
                defaultButton=QMessageBox.No,
            )
            == QMessageBox.Yes
        ):
            self.bulk(False)
            vault.location(key).unlink(missing_ok=True)
            self.state.set(
                accounts.KEY, {**self.state.get(accounts.KEY, {}), key: None}
            )
            self.reload()

    def check(self, discover=False):
        self.status.show()
        key = self.keys.currentData()
        cfg = self.items[key]
        if not cfg["keyless"] and not vault.location(key).is_file():
            self.status.setText("Set an API key first.")
            return
        self.status.setText("Checking the model list…")

        def query():
            return (
                key,
                discover,
                api.discover(
                    {
                        "provider": key,
                        "keyless": cfg["keyless"],
                        "endpoint": cfg["base"] + "/chat/completions",
                    }
                ),
            )

        self.keys.setEnabled(False)
        QThreadPool.globalInstance().start(Job(query, self.checked))

    def checked(self, result):
        self.status.show()
        self.keys.setEnabled(True)
        if isinstance(result, int):
            self.status.setText(
                {
                    401: "Authentication failed (401). Check the saved API key.",
                    403: "Model list access denied (403). Check provider permissions or network restrictions.",
                }.get(result, "Cannot list models. Check the service address or add models manually under Edit.")
            )
        elif result[0] == self.keys.currentData():
            key, edit, names = result
            self.discovered[key] = names
            self.status.setText(f"Connected   ·   {len(names)} models available")
            if edit and self.isVisible():
                self.edit(key)
