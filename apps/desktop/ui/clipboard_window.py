"""Linux Clipboard panel and on-demand CopyQ picker."""

from __future__ import annotations

import ast
import subprocess
from functools import partial

import clipboard_backend as backend
from catalog import BIN
from PySide6.QtCore import (
    QByteArray,
    QFileSystemWatcher,
    QObject,
    QSize,
    Qt,
    QThreadPool,
    QTimer,
    Signal,
)
from PySide6.QtGui import QIcon, QKeySequence, QPixmap, QShortcut
from PySide6.QtWidgets import (
    QCheckBox,
    QDialog,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QPlainTextEdit,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)
from shortcuts import canonical, kde

HISTORY = ["kwin", "dot-copyq-history-meta", "KWin", "Open Clipboard History (Meta+V)"]


IMAGE = [
    "kwin",
    "dot-paste-image-path",
    "KWin",
    "Paste Clipboard Image as Temporary Path",
]


def shortcut(identity):
    values = ast.literal_eval(kde("shortcut", repr(identity)))[0]
    return QKeySequence(values[0]).toString() if values else ""


def binding(value):
    _, code = canonical(value)
    if kde("action", str(code)) not in ("(@as [],)", "([],)"):
        raise ValueError("That shortcut is in use. Choose another one.")
    return code


def bind(identity, code):
    kde("setShortcut", repr(identity), repr([code]), "4")
    if shortcut(identity) != QKeySequence(code).toString():
        raise ValueError("KDE could not assign this shortcut.")


def note(text):
    label = QLabel(text)
    label.setTextFormat(Qt.PlainText)
    label.setWordWrap(True)
    label.setObjectName("muted")
    return label


class Job(QObject):
    finished = Signal(object, object)

    def __init__(self, owner, callback):
        super().__init__(owner)
        self.finished.connect(callback, Qt.QueuedConnection)

    def run(self, task):
        def worker():
            try:
                result, error = task(), None
            except ValueError as exc:
                result, error = None, str(exc)
            except (
                OSError,
                subprocess.SubprocessError,
                KeyError,
                TypeError,
                RuntimeError,
            ):
                result, error = (
                    None,
                    "Could not complete this action. Check CopyQ and the KDE session.",
                )
            try:
                self.finished.emit(result, error)
            except RuntimeError:
                pass  # The panel closed.

        QThreadPool.globalInstance().start(worker)


def preferences():
    result = backend.query("load")
    result["keys"] = []
    for identity in (HISTORY, IMAGE):
        try:
            result["keys"].append(shortcut(identity))
        except (ValueError, SyntaxError, OSError, subprocess.SubprocessError):
            result["keys"].append("")
    return result


def save(values, custom, old, key):
    changes = [
        (identity, binding(after))
        for identity, before, after in zip((HISTORY, IMAGE), old, key, strict=True)
        if before and before != after
    ]
    if len({code for _, code in changes}) != len(changes):
        raise ValueError("Choose a different shortcut for each action.")
    backend.check_route(custom)
    result = backend.save(*values)
    try:
        backend.route(custom)
        for identity, code in changes:
            bind(identity, code)
    except (ValueError, OSError, subprocess.SubprocessError):
        raise ValueError(
            "CopyQ preferences saved. Reload to check which shortcut changes took effect."
        ) from None
    return result


class ClipboardSettings(QWidget):
    def __init__(self):
        super().__init__()
        box = QVBoxLayout(self)
        box.setContentsMargins(0, 6, 0, 0)
        self.notice = note("Reading CopyQ preferences…")
        box.addWidget(self.notice)
        self.form = QWidget()
        box.addWidget(self.form)
        fields = QFormLayout(self.form)
        fields.setContentsMargins(0, 0, 0, 0)
        fields.setRowWrapPolicy(QFormLayout.WrapLongRows)
        self.limit = QSpinBox()
        self.limit.setRange(1, 100000)
        self.image = QSpinBox()
        self.image.setRange(1, 1024)
        self.image.setSuffix(" MiB")
        for spin in (self.limit, self.image):
            spin.setMaximumWidth(150)
            spin.setButtonSymbols(QSpinBox.NoButtons)
        fields.addRow("&History limit per tab", self.limit)
        fields.addRow("Maximum &image size", self.image)
        self.flags = {}
        for key, text in [
            ("check_clipboard", "Record new clipboard items"),
            ("activate_pastes", "Paste when activating an item"),
            ("move", "Move reused clips to the top"),
            ("text_wrap", "Wrap text in CopyQ"),
            ("save_filter_history", "Remember searches in CopyQ"),
        ]:
            self.flags[key] = QCheckBox(text)
            fields.addRow(self.flags[key])
        fields.addRow(
            note(
                "Skip new items containing any of these phrases, one per line. Window exclusions need a title from the source app, which Wayland may omit."
            )
        )
        self.titles, self.phrases = QPlainTextEdit(), QPlainTextEdit()
        for label, field, hint in [
            ("Window &titles", self.titles, "Private browsing"),
            ("Clipboard te&xt", self.phrases, "Internal draft"),
        ]:
            field.setMaximumHeight(74)
            field.setPlaceholderText(hint)
            fields.addRow(label, field)
        self.custom = QCheckBox("Use the Desktop Mods picker for history shortcuts")
        fields.addRow(self.custom)
        self.keys = [QLineEdit(), QLineEdit()]
        fields.addRow("History &shortcut", self.keys[0])
        fields.addRow("Image &path shortcut", self.keys[1])
        fields.addRow(
            note(
                "Presentation mode uses a separate CopyQ history. Stop it to merge new items back and restore your picker."
            )
        )
        buttons = QHBoxLayout()
        self.apply = QPushButton("Save changes")
        self.apply.setProperty("primary", True)
        self.refresh = QPushButton("Reload")
        buttons.addWidget(self.apply)
        buttons.addWidget(self.refresh)
        buttons.addStretch()
        box.addLayout(buttons)
        self.job = Job(self, self.completed)
        self.refresh.clicked.connect(self.load)
        self.apply.clicked.connect(self.submit)
        self.load()

    def start(self, task):
        self.form.setEnabled(False)
        self.apply.setEnabled(False)
        self.refresh.setEnabled(False)
        self.job.run(task)

    def load(self):
        self.loading = True
        self.start(preferences)

    def submit(self):
        self.loading = False
        opts = {k: v.isChecked() for k, v in self.flags.items()}
        opts["clipboard_mime_size_limit"] = self.mime
        values = (
            opts,
            self.image.value(),
            self.limit.value(),
            self.titles.toPlainText(),
            self.phrases.toPlainText(),
        )
        self.start(
            partial(
                save,
                values,
                self.custom.isChecked(),
                self.old,
                [field.text().strip() for field in self.keys],
            )
        )

    def completed(self, data, error):
        self.refresh.setEnabled(True)
        self.form.setVisible(not backend.presenting())
        self.form.setEnabled(not error or not self.loading)
        self.apply.setEnabled(self.form.isEnabled() and not backend.presenting())
        if error:
            self.notice.setText(error)
            return
        opts = data["options"]
        self.mime = opts["clipboard_mime_size_limit"]
        if self.loading:
            self.limit.setValue(int(opts["maxitems"]))
            self.image.setValue(backend.image_limit(self.mime))
            for key, field in self.flags.items():
                field.setChecked(opts[key] == "true")
            self.titles.setPlainText("\n".join(data["titles"]))
            self.phrases.setPlainText("\n".join(data["phrases"]))
            self.custom.setChecked(backend.ROUTE.exists())
            for field, value in zip(self.keys, data["keys"], strict=True):
                field.setText(value)
                field.setEnabled(bool(value))
                field.setPlaceholderText("KDE shortcut unavailable")
        self.old = [field.text().strip() for field in self.keys]
        self.notice.setText(
            ("" if self.loading else "Saved · ")
            + str(data["count"])
            + " clips in CopyQ"
        )


class Picker(QDialog):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Clipboard history")
        self.resize(570, 470)
        box = QVBoxLayout(self)
        self.search = QLineEdit()
        self.search.setPlaceholderText("Search clipboard history…")
        self.search.setAccessibleName("Search history")
        box.addWidget(self.search)
        self.rows = QListWidget()
        self.rows.setIconSize(QSize(56, 40))
        self.rows.setAccessibleName("History items")
        box.addWidget(self.rows)
        bar = QHBoxLayout()
        self.status = note("Loading…")
        bar.addWidget(self.status, 1)
        box.addLayout(bar)
        self.more = QPushButton("More")
        self.copy = QPushButton("Copy")
        self.paste = QPushButton("Paste")
        for button in (self.more, self.copy, self.paste):
            button.setAutoDefault(False)
            bar.addWidget(button)
        self.job = Job(self, self.completed)
        self.pending = False
        self.busy = False
        self.picking = False
        self.timer = QTimer(self, singleShot=True, interval=170)
        self.timer.timeout.connect(self.load)
        self.search.textChanged.connect(self.changed)
        self.next = 0
        self.more.hide()
        self.more.clicked.connect(lambda: self.load(self.next))
        self.copy.clicked.connect(lambda: self.pick(False))
        self.paste.clicked.connect(lambda: self.pick(True))

        self.rows.itemActivated.connect(self.activate)
        for keys, step in [("Down", 1), ("Up", -1), ("Ctrl+N", 1), ("Ctrl+P", -1)]:
            QShortcut(QKeySequence(keys), self, activated=partial(self.move, step))
        QShortcut(QKeySequence("Ctrl+R"), self, activated=self.load)
        self.watch = QFileSystemWatcher(self)
        backend.STATE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.watch.addPath(str(backend.STATE.parent))
        self.watch.directoryChanged.connect(self.reject)
        self.finished.connect(self.rows.clear)
        self.load()

    def move(self, step):
        self.rows.setCurrentRow(
            max(0, min(self.rows.count() - 1, self.rows.currentRow() + step))
        )

    def changed(self):
        self.rows.clear()
        self.more.hide()
        self.timer.start()

    def load(self, start=0):
        if self.busy:
            self.pending = True
            return
        if not start:
            self.rows.clear()
        self.busy = True
        self.more.hide()
        self.status.setText("Searching…")
        self.term = self.search.text()
        self.job.run(partial(backend.query, "list", start=start, search=self.term))

    def activate(self):
        self.pick(self.paste.isDefault())

    def pick(self, paste):
        item = self.rows.currentItem()
        if self.busy or not item or backend.presenting() or not self.isVisible():
            return
        if paste and not (BIN / "dot-copyq-paste").is_file():
            return
        self.busy = self.picking = True
        self.search.setReadOnly(True)
        self.want_paste = paste
        self.job.run(partial(backend.query, "pick", **item.data(Qt.UserRole)))

    def completed(self, data, error):
        self.busy = False
        if backend.presenting():
            self.reject()
            return
        if error:
            self.picking = False
            self.search.setReadOnly(False)
            self.status.setText(error + "  Ctrl+R to retry.")
            return
        if self.picking:
            paste = self.want_paste and self.isActiveWindow()
            self.accept()
            if paste:
                from PySide6.QtCore import QProcess

                if not QProcess.startDetached(
                    str(BIN / "dot-copyq-paste"), ["--paste"]
                )[0]:
                    from PySide6.QtWidgets import QMessageBox

                    QMessageBox.warning(
                        None, "Clipboard", "Copied. Use Ctrl+V to paste manually."
                    )
            return
        if self.pending or self.term != self.search.text():
            self.pending = False
            self.load()
            return
        for row in data["rows"]:
            item = QListWidgetItem(("▧  " if row["image"] else "") + row["label"])
            if row.get("preview"):
                pix = QPixmap()
                if pix.loadFromData(
                    QByteArray.fromBase64(row["preview"].encode()), "PNG"
                ):
                    item.setIcon(
                        QIcon(
                            pix.scaled(
                                56, 40, Qt.KeepAspectRatio, Qt.SmoothTransformation
                            )
                        )
                    )
            item.setData(Qt.UserRole, {k: row[k] for k in ("row", "tab", "token")})
            self.rows.addItem(item)
        if self.rows.currentRow() < 0:
            self.rows.setCurrentRow(0)
        self.next = data["next"]
        self.more.setVisible(self.next < data["total"])
        available = (BIN / "dot-copyq-paste").is_file()
        self.paste.setEnabled(available)
        self.paste.setDefault(data["paste"] and available)
        self.copy.setDefault(not self.paste.isDefault())
        self.status.setText(f"{self.rows.count()} shown · {data['total']} clips")
