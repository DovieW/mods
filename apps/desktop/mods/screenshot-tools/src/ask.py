import html
import json
import os
import sys

try:
    from PySide6.QtCore import QEvent, QProcess, QSocketNotifier, Qt, QTimer, Signal
    from PySide6.QtGui import QColor, QIcon, QPalette
    from PySide6.QtWidgets import (
        QApplication, QDialog, QFrame, QHBoxLayout, QLabel, QLineEdit, QPushButton,
        QScrollArea, QToolButton, QVBoxLayout, QWidget,
    )
except ImportError:
    sys.exit("Ask AI needs PySide6.")


class AskDialog(QDialog):
    replied = Signal(object)
    def __init__(self, settings):
        super().__init__()
        self.setWindowTitle("Ask AI")
        self.resize(620, 445)
        self.feedback = settings.get("feedback")
        self.copy_response = settings["copyResponse"]

        self.transcript = QScrollArea()
        self.transcript.setAccessibleName("Conversation")
        self.transcript.setWidgetResizable(True)
        self.transcript.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.transcript.setFrameShape(QFrame.Shape.NoFrame)
        messages = QWidget()
        self.messages = QVBoxLayout(messages)
        self.messages.setContentsMargins(8, 8, 8, 8)
        self.messages.setSpacing(12)
        self.messages.addStretch()
        self.transcript.setWidget(messages)
        self.transcript.viewport().installEventFilter(self)
        self.question = QLineEdit(settings.get("initialQuestion", ""))
        self.question.setAccessibleName("Question about the selected region")
        self.question.setPlaceholderText("Ask about the selected region")
        self.send = QPushButton("&Send")
        self.send.setDefault(True)
        self.status = QLabel("Web search available" if settings["webSearch"] else "")
        self.status.setTextFormat(Qt.TextFormat.PlainText)
        self.status.setWordWrap(True)

        input_row = QHBoxLayout()
        input_row.addWidget(self.question, 1)
        input_row.addWidget(self.send)
        layout = QVBoxLayout(self)
        layout.addWidget(self.transcript, 1)
        layout.addLayout(input_row)
        layout.addWidget(self.status)

        self.pending_question = None
        self.incoming = b""
        self.clipboard = QProcess(self)
        self.clipboard.setStandardOutputFile(QProcess.nullDevice())
        self.clipboard.setStandardErrorFile(QProcess.nullDevice())
        self.clipboard.started.connect(self.write_clipboard)
        self.clipboard.finished.connect(self.clipboard_finished)
        self.clipboard.errorOccurred.connect(self.clipboard_failed)
        self.copying = ""
        self.next_copy = None

        if os.name == "nt":
            import threading
            self.replied.connect(self.show_reply)
            def receive():
                for line in sys.stdin:
                    self.replied.emit(json.loads(line))
            threading.Thread(target=receive, daemon=True).start()
        else:
            self.notifier = QSocketNotifier(sys.stdin.fileno(), QSocketNotifier.Type.Read, self)
            self.notifier.activated.connect(self.read_reply)
        self.question.textChanged.connect(self.update_send)
        self.send.clicked.connect(self.submit)
        self.question.setFocus()
        self.update_send()
        if self.question.text().strip():
            QTimer.singleShot(0, self.submit)

    def update_send(self):
        self.send.setEnabled(self.pending_question is None and bool(self.question.text().strip()))

    def submit(self):
        question = self.question.text().strip()
        if self.pending_question is not None or not question:
            return
        self.pending_question = question
        self.append_message(question, is_user=True)
        self.question.clear()
        self.question.setReadOnly(True)
        self.update_send()
        self.status.setText("Waiting for an answer…")
        print(json.dumps({"question": question}), flush=True)

    def read_reply(self):
        data = os.read(sys.stdin.fileno(), 65536)
        if not data:
            self.notifier.setEnabled(False)
            self.status.setText("Ask AI disconnected.")
            self.send.setEnabled(False)
            return
        self.incoming += data
        if b"\n" not in self.incoming:
            return
        line, self.incoming = self.incoming.split(b"\n", 1)
        self.show_reply(json.loads(line))

    def show_reply(self, reply):
        question, self.pending_question = self.pending_question, None
        self.question.setReadOnly(False)
        if "error" in reply:
            self.question.setText(question or "")
            self.status.setText(reply["error"])
        else:
            answer = reply.get("answer")
            self.append_message(answer or "The provider did not return an answer.", citations=reply.get("citations", []))
            self.question.setPlaceholderText("Ask a follow-up")
            self.status.clear()
            if answer and self.copy_response:
                QTimer.singleShot(0, lambda: self.copy_message(answer))
        self.update_send()
        self.question.setFocus()

    def append_message(self, message, is_user=False, citations=()):
        row = QHBoxLayout()
        column = QWidget()
        bubble_column = QVBoxLayout(column)
        bubble_column.setContentsMargins(0, 0, 0, 0)
        bubble_column.setSpacing(2)
        bubble = QLabel()
        bubble.setWordWrap(True)
        bubble.setTextFormat(Qt.TextFormat.RichText)
        bubble.setTextInteractionFlags(Qt.TextInteractionFlag.TextBrowserInteraction)
        bubble.setOpenExternalLinks(True)
        bubble.setAccessibleName("You" if is_user else "Luna")
        bubble.setMaximumWidth(self.transcript.viewport().width() * 4 // 5)
        palette = self.palette()
        color = palette.color(QPalette.ColorRole.Base)
        if is_user:
            background = palette.color(QPalette.ColorRole.Window)
            accent = palette.color(QPalette.ColorRole.Highlight)
            color = QColor.fromRgbF(
                0.72 * background.redF() + 0.28 * accent.redF(),
                0.72 * background.greenF() + 0.28 * accent.greenF(),
                0.72 * background.blueF() + 0.28 * accent.blueF(),
            )
        bubble.setStyleSheet(f"QLabel {{ background-color: {color.name()}; border-radius: 10px; padding: 10px 13px; }}")
        text = html.escape(message).replace("\n", "<br>")
        if citations:
            links = " · ".join(
                f'<a href="{html.escape(source["url"], quote=True)}">{html.escape(source["title"])}</a>'
                for source in citations
            )
            text += f"<br><br><b>Sources:</b> {links}"
        bubble.setText(text)
        bubble_column.addWidget(bubble)

        copy = QToolButton()
        icon = QIcon.fromTheme("edit-copy")
        if icon.isNull():
            copy.setText("⧉")
        else:
            copy.setIcon(icon)
        copy.setAutoRaise(True)
        copy.setToolTip("Copy message")
        copy.setAccessibleName("Copy your message" if is_user else "Copy assistant message")
        copy.clicked.connect(lambda: self.copy_message(message))
        alignment = Qt.AlignmentFlag.AlignRight if is_user else Qt.AlignmentFlag.AlignLeft
        bubble_column.addWidget(copy, alignment=alignment)
        if is_user:
            row.addStretch(1)
        row.addWidget(column, 0 if is_user else 4)
        if not is_user:
            row.addStretch(1)
        self.messages.insertLayout(self.messages.count() - 1, row)
        QTimer.singleShot(0, self.scroll_to_latest)

    def eventFilter(self, watched, event):
        if event.type() == QEvent.Type.Resize and watched is self.transcript.viewport():
            maximum = event.size().width() * 4 // 5
            for bubble in self.transcript.widget().findChildren(QLabel):
                bubble.setMaximumWidth(maximum)
        return super().eventFilter(watched, event)

    def scroll_to_latest(self):
        scrollbar = self.transcript.verticalScrollBar()
        scrollbar.setValue(scrollbar.maximum())

    def copy_message(self, message):
        if os.name == "nt":
            QApplication.clipboard().setText(message)
            self.status.setText("Copied to clipboard.")
            return
        if self.clipboard.state() != QProcess.ProcessState.NotRunning:
            self.next_copy = message
            return
        self.copying = message
        self.clipboard.start("wl-copy", ["--type", "text/plain;charset=utf-8"])

    def write_clipboard(self):
        self.clipboard.write(self.copying.encode("utf-8"))
        self.clipboard.closeWriteChannel()

    def clipboard_finished(self, code, status):
        if self.next_copy is not None:
            message, self.next_copy = self.next_copy, None
            self.copy_message(message)
        elif self.pending_question is None:
            copied = code == 0 and status == QProcess.ExitStatus.NormalExit
            if copied and self.feedback:
                QProcess.startDetached(self.feedback, ["text"])
            self.status.setText("Copied to clipboard." if copied else "Could not copy to the clipboard.")

    def clipboard_failed(self, error):
        if error == QProcess.ProcessError.FailedToStart:
            self.next_copy = None
            if self.pending_question is None:
                self.status.setText("Could not copy to the clipboard.")


if __name__ == "__main__":
    settings = json.loads(sys.stdin.readline())
    app = QApplication(["ask-luna"])
    app.setApplicationName("Ask AI")
    AskDialog(settings).exec()
