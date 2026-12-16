"""Quick transcription runs only after an explicit local action."""

import base64
import io
import shutil
import wave
from pathlib import Path

from PySide6.QtCore import QProcess, QThreadPool, QTimer
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QFileDialog,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPlainTextEdit,
    QVBoxLayout,
    QWidget,
)
from catalog_window import button
from provider_window import row, Job
import speech
import transcript_store as store


class QuickTranscription(QDialog):
    def __init__(self, state):
        super().__init__()
        self.state = state
        self.setWindowTitle("Quick Transcription · Desktop Mods")
        self.resize(680, 540)
        self.offset = 0
        self.pending = None
        self.current = None
        self.busy = False
        self.recording = None
        self.selected_part = -1
        self.dirty = False
        layout = QVBoxLayout(self)
        self.account = QComboBox()
        self.account.setAccessibleName("Transcription account")
        status = speech.status(state, False)
        self.account.addItem("Choose a transcription account", None)
        for route in status["choices"]:
            if route["kind"] in speech.BATCH:
                self.account.addItem(route["name"] + " · " + route["model"], route)
                if route == status["default"]:
                    self.account.setCurrentIndex(self.account.count() - 1)
        row(layout, self.account, button("Make default", self.default))
        self.record = button("Record dictation", self.toggle)
        self.record.setVisible(bool(shutil.which("parec")))
        self.audio = QCheckBox("Keep file audio")
        self.dictation = QCheckBox("Keep dictation audio")
        for box, key, initial in (
            (self.audio, "file", False),
            (self.dictation, "dictation", True),
        ):
            box.setChecked(state.get("speech.audio." + key, initial))
            box.toggled.connect(
                lambda checked, k=key: state.set("speech.audio." + k, checked)
            )
        row(
            layout,
            button("Transcribe file…", self.choose),
            self.record,
            self.audio,
            self.dictation,
        )
        self.library = QComboBox()
        self.library.setAccessibleName("Save destination")
        for text, value in (
            ("Desktop library", "local"),
            ("Kol library", "kol"),
            ("Don’t save", "none"),
        ):
            self.library.addItem(text, value)
        self.library.setCurrentIndex(
            max(0, self.library.findData(state.get("speech.destination", "local")))
        )
        self.library.currentIndexChanged.connect(self.switch)
        self.search = QLineEdit()
        self.search.setPlaceholderText("Search transcripts")
        self.search.returnPressed.connect(self.refresh)
        row(layout, self.library, self.search, button("Search", self.refresh))
        self.list = QComboBox()
        self.list.setAccessibleName("Saved transcripts")
        row(
            layout,
            self.list,
            button("Previous", lambda: self.page(-50)),
            button("Next", lambda: self.page(50)),
            button("Load", self.load),
            button("Open in Kol", self.open_kol),
        )
        self.title = QLineEdit()
        self.title.setPlaceholderText("Title")
        layout.addWidget(self.title)
        self.parts = QComboBox()
        self.parts.setAccessibleName("Passage")
        self.parts.activated.connect(self.select)
        layout.addWidget(self.parts)
        self.editor = QPlainTextEdit()
        self.editor.setAccessibleName("Transcript")
        self.title.textEdited.connect(self.mark_dirty)
        self.editor.textChanged.connect(self.mark_dirty)
        layout.addWidget(self.editor)
        self.note = QLabel(
            "Select a file up to 25 MB. Only the selected account receives audio."
        )
        self.note.setWordWrap(True)
        layout.addWidget(self.note)
        self.retry = button("Retry saving", self.save_new)
        self.retry.hide()
        row(
            layout,
            self.retry,
            None,
            button("Save edits", self.edit),
            button("Delete", self.remove),
        )
        self.refresh()

    def mark_dirty(self):
        self.dirty = True

    def may_replace(self):
        if self.pending:
            self.note.setText("Retry saving the pending transcript before continuing.")
            return False
        return (
            not self.dirty
            or QMessageBox.question(
                self,
                "Unsaved edits",
                "Discard unsaved changes?",
                defaultButton=QMessageBox.No,
            )
            == QMessageBox.Yes
        )

    def default(self):
        route = self.account.currentData()
        if route:
            self.state.set("ai.default.transcription", route["alias"])
            self.note.setText("Saved the Desktop Mods transcription default.")

    def submit(self, work, finish):
        if self.busy or self.recording:
            return
        self.busy = True
        self.setEnabled(False)
        self.note.setText("Working…")

        def done(result):
            self.delivery = None
            self.busy = False
            self.setEnabled(True)
            if isinstance(result, int):
                self.note.setText(
                    "Could not complete this action. Check access and reload before retrying. Your selection is unchanged."
                )
                return
            self.note.clear()
            finish(result)

        job = Job(work, done)
        self.delivery = job.signals
        QThreadPool.globalInstance().start(job)

    def call(self, action, done, **args):
        dest = self.library.currentData()
        if dest == "none":
            return
        self.submit(
            lambda: (
                store.kol(action=action, **args)
                if dest == "kol"
                else store.local(self.state, action, **args)
            ),
            done,
        )

    def switch(self):
        if not self.may_replace():
            self.library.blockSignals(True)
            self.library.setCurrentIndex(
                self.library.findData(self.state.get("speech.destination", "local"))
            )
            self.library.blockSignals(False)
            return
        self.title.clear()
        self.editor.clear()
        self.parts.clear()
        self.dirty = False
        self.state.set("speech.destination", self.library.currentData())
        self.list.clear()
        self.current = None
        self.refresh()

    def page(self, diff):
        self.refresh(max(0, self.offset + diff))

    def refresh(self, offset=0):
        self.offset = int(offset)

        def show(items):
            self.list.clear()
            for item in items:
                self.list.addItem(item["title"], item)

        self.call("list", show, offset=self.offset, search=self.search.text())

    def select(self, index):
        if not self.may_replace():
            self.parts.setCurrentIndex(self.selected_part)
            return
        self.selected_part = index
        p = self.parts.itemData(index)
        if p:
            self.editor.setPlainText(p["text"])
            self.title.setText(self.current["record"]["title"])
            self.dirty = False

    def load(self):
        item = self.list.currentData()
        if not item or not self.may_replace():
            return

        def show(doc):
            self.current = doc
            self.title.setText(doc["record"]["title"])
            self.parts.clear()
            for p in doc["parts"]:
                self.parts.addItem(str(p["seq"]) + " · " + p["text"][:80], p)
            self.editor.clear()
            self.dirty = False
            self.select(0)

        self.call("get", show, **item)

    def open_kol(self):
        item = self.list.currentData()
        if item and self.library.currentData() == "kol":

            def open_item():
                if not QProcess.startDetached(
                    str(store.executable("kol")), ["library", item["id"]]
                )[0]:
                    raise ValueError()
                return {}

            self.submit(open_item, lambda _: None)

    def change(self, action, **args):
        doc = self.current
        if not doc:
            return

        def saved(result):
            if action == "delete":
                self.title.clear()
                self.editor.clear()
                self.parts.clear()
                self.current = None
            else:
                doc["revision"] = result["revision"]
                doc["record"]["title"] = self.title.text().strip()
                self.title.setText(doc["record"]["title"])
                if "seq" in args:
                    p = self.parts.currentData()
                    p["text"] = args["text"]
                    self.parts.setItemData(self.parts.currentIndex(), p)
                    self.parts.setItemText(
                        self.parts.currentIndex(),
                        str(p["seq"]) + " · " + p["text"][:80],
                    )
            self.dirty = False
            self.refresh()

        self.call(
            action,
            saved,
            id=doc["record"]["id"],
            scope=doc.get("scope"),
            revision=doc["revision"],
            **args,
        )

    def edit(self):
        p = self.parts.currentData()
        self.change(
            "edit",
            title=self.title.text(),
            **({"seq": p["seq"], "text": self.editor.toPlainText()} if p else {}),
        )

    def remove(self):
        if (
            self.current
            and QMessageBox.question(
                self,
                "Delete transcript",
                "Delete this transcript and all its attachments?",
            )
            == QMessageBox.Yes
        ):
            self.change("delete", confirmed=True)

    def save_new(self):
        if not self.pending:
            return
        dest, entry = self.pending
        if self.library.currentData() != dest:
            self.note.setText("Choose the original destination to retry.")
            return

        def saved(result):
            self.pending = None
            self.retry.hide()
            self.editor.setReadOnly(False)
            self.title.setReadOnly(False)
            self.current = dict(
                **entry["document"],
                revision=result["revision"],
                scope=result.get("scope"),
            )
            for part in self.current["parts"]:
                self.parts.addItem(str(part["seq"]) + " · " + part["text"][:80], part)
            self.selected_part = 0
            self.dirty = False
            self.refresh()

        self.call("create", saved, **entry)

    def transcribe(self, kind, title, data, fmt):
        route = self.account.currentData()
        if not route:
            self.note.setText("Choose a transcription account first.")
            return
        dest = self.library.currentData()
        keep = (
            self.dictation.isChecked()
            if kind == "dictation"
            else self.audio.isChecked()
        )

        def done(result):
            self.current = None
            self.parts.clear()
            self.title.setText(title)
            self.editor.setPlainText(result["text"])
            if dest != "none":
                self.pending = (
                    dest,
                    store.entry(
                        kind, title, result["text"], fmt, data if keep else None
                    ),
                )
                self.editor.setReadOnly(True)
                self.title.setReadOnly(True)
                self.retry.show()
                self.save_new()

        self.submit(
            lambda: speech.submit(
                self.state,
                dict(
                    route,
                    task="transcribe",
                    format=fmt,
                    audio=base64.b64encode(data).decode(),
                ),
                browser=False,
            ),
            done,
        )

    def choose(self):
        if self.recording or not self.may_replace():
            return
        if not self.account.currentData():
            self.note.setText("Choose a transcription account first.")
            return
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Transcribe audio",
            "",
            "Audio (*.wav *.mp3 *.m4a *.ogg *.webm *.flac)",
        )
        if path:
            file = Path(path)
            if not file.is_file() or not 0 < file.stat().st_size <= 25 * 1024 * 1024:
                self.note.setText("Select a file up to 25 MB.")
                return
            self.transcribe(
                "file", file.name, file.read_bytes(), file.suffix[1:].lower()
            )

    def toggle(self):
        if self.recording:
            self.recording.terminate()
            return
        if not self.account.currentData():
            self.note.setText("Choose an account before recording.")
            return
        if not self.may_replace():
            return
        p = self.recording = QProcess(self)
        buffer = bytearray()

        def receive():
            buffer.extend(p.readAllStandardOutput().data())
            if len(buffer) >= 48000 * 480:
                p.terminate()

        def finish(*_):
            if self.recording != p:
                return
            receive()
            self.recording = None
            self.record.setText("Record dictation")
            self.recording_controls(True)
            p.deleteLater()
            if len(buffer) < 4800:
                self.note.setText("No recording. Check microphone access.")
                return
            audio = io.BytesIO()
            with wave.open(audio, "wb") as output:
                output.setparams((1, 2, 24000, 0, "NONE", "NONE"))
                output.writeframes(buffer[: 48000 * 480])
            self.transcribe("dictation", "Dictation", audio.getvalue(), "wav")

        p.readyReadStandardOutput.connect(receive)
        p.finished.connect(finish)
        p.errorOccurred.connect(
            lambda error: finish() if error == QProcess.FailedToStart else None
        )
        self.record.setText("Stop and transcribe")
        self.note.setText(
            "Recording the default microphone. Stops after eight minutes."
        )
        self.recording_controls(False)
        p.start("parec", ["--raw", "--rate=24000", "--channels=1", "--format=s16le"])
        QTimer.singleShot(
            480000, self, lambda: p.terminate() if self.recording == p else None
        )

    def recording_controls(self, enabled):
        for w in self.findChildren(QWidget):
            if w != self.record and not w.isAncestorOf(self.record):
                w.setEnabled(enabled)

    def reject(self):
        if self.busy:
            return
        if self.pending or self.recording or self.dirty:
            if (
                QMessageBox.question(
                    self,
                    "Unsaved transcription",
                    "Close and discard unsaved changes or audio?",
                    defaultButton=QMessageBox.No,
                )
                != QMessageBox.Yes
            ):
                return
        if self.recording:
            p, self.recording = self.recording, None
            p.kill()
            p.waitForFinished(1500)
        super().reject()
