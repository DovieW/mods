"""Keyboard-first palette. No provider access until an AI action is selected."""
from __future__ import annotations
import json
from pathlib import Path
import shutil
import tempfile

from PySide6.QtCore import QObject, QThreadPool, Qt, Signal, QProcess, QProcessEnvironment, QSize
from PySide6.QtGui import QImage, QPixmap, QKeySequence, QShortcut
from PySide6.QtWidgets import (QApplication, QDialog, QHBoxLayout, QLabel,
                               QLineEdit, QListWidget, QListWidgetItem, QPushButton, QVBoxLayout)
from catalog import ACTIONS, SYSTEM, BIN
import image_source
from capture_settings import feedback
from symbols import icon, ACTIONS as ACTION_ICONS

KEYS = {"T": "extract-text", "A": "ask", "W": "ask-web", "L": "translate", "M": "markup",
        "E": "edit", "C": "crop", "B": "redact", "P": "path", "S": "save", "R": "send", "G": "imagegen"}


class Worker(QObject):
    complete = Signal(object)
    failed = Signal()

    def __init__(self, operation):
        super().__init__()
        self.operation = operation

    def run(self):
        try:
            value = self.operation()
        except Exception:
            self.failed.emit()
        else:
            self.complete.emit(value)


class Palette(QDialog):
    def __init__(self, controller):
        super().__init__(None, Qt.WindowType.Dialog | Qt.WindowType.WindowStaysOnTopHint)
        self.controller = controller
        self.setWindowTitle("Image Actions")
        self.setAccessibleName("Image actions")
        self.resize(445, 585)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 12, 16, 14)
        layout.setSpacing(9)
        top = QHBoxLayout()
        self.preview = QLabel()
        self.preview.setFixedSize(115, 76)
        self.preview.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.summary = QLabel()
        self.summary.setTextFormat(Qt.TextFormat.PlainText)
        self.summary.setWordWrap(True)
        self.summary.setAccessibleName("Image source and dimensions")
        top.addWidget(self.preview)
        top.addWidget(self.summary, 1)
        layout.addLayout(top)
        self.query = QLineEdit()
        self.query.setAccessibleName("Search image actions")
        self.query.setPlaceholderText("Search actions    /")
        self.query.setClearButtonEnabled(True)
        self.query.setMinimumHeight(34)
        self.query.textChanged.connect(self.filter)
        self.query.returnPressed.connect(self.choose)
        layout.addWidget(self.query)
        self.list = QListWidget()
        self.list.setAccessibleName("Image actions")
        self.list.setUniformItemSizes(True)
        self.list.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.list.itemClicked.connect(self.choose)
        self.list.itemActivated.connect(self.choose)
        layout.addWidget(self.list)
        for key, action in KEYS.items():
            title = ACTIONS["screenshot " + action][1]["name"]
            row = QListWidgetItem(icon(ACTION_ICONS[action]), f"  {key}      {title}")
            row.setSizeHint(QSize(280, 32))
            row.setData(Qt.ItemDataRole.UserRole, action)
            row.setData(Qt.ItemDataRole.AccessibleTextRole, title + ", key " + key)
            self.list.addItem(row)
        buttons = QHBoxLayout()
        for name, slot in [("Capture Region", controller.capture), ("Choose Image…", controller.pick)]:
            btn = QPushButton(name)
            btn.setAutoDefault(False)
            btn.clicked.connect(slot)
            buttons.addWidget(btn)
        layout.addLayout(buttons)
        self.filter()
        QShortcut(QKeySequence("Ctrl+K"), self, activated=self.query.setFocus)
        self.list.installEventFilter(self)

    def eventFilter(self, watched, event):
        from PySide6.QtCore import QEvent
        if watched is self.list and event.type() == QEvent.Type.KeyPress:
            if event.key() == Qt.Key.Key_Slash:
                self.query.setFocus()
                return True
            if not event.modifiers() and event.text().upper() in KEYS:
                action = KEYS[event.text().upper()]
                self.controller.perform(action)
                return True
        return super().eventFilter(watched, event)

    def filter(self):
        found = False
        for index in range(self.list.count()):
            item = self.list.item(index)
            hide = self.query.text().casefold() not in item.text().casefold()
            item.setHidden(hide)
            if not hide and not found:
                self.list.setCurrentItem(item)
                found = True
        if not found:
            self.list.setCurrentRow(-1)

    def choose(self, *_):
        if self.isVisible() and (item := self.list.currentItem()) and not item.isHidden():
            self.controller.perform(item.data(Qt.ItemDataRole.UserRole))

    def show_image(self, image, source, *, loading=False):
        if image.isNull():
            self.preview.clear()
            self.summary.setText(source or "No image found. Choose a file or capture a region.")
        else:
            self.preview.setPixmap(QPixmap.fromImage(image.scaled(self.preview.size(), Qt.AspectRatioMode.KeepAspectRatio,
                                                                 Qt.TransformationMode.SmoothTransformation)))
            self.summary.setText(f"{source}\n{image.width()} × {image.height()} px")
        self.list.setEnabled(loading or not image.isNull())

    def open_menu(self):
        self.query.clear()
        self.filter()
        self.show()
        self.raise_()
        self.activateWindow()
        self.list.setFocus()

    def hideEvent(self, event):
        self.controller.dismiss()
        super().hideEvent(event)


class ImageActions:
    def __init__(self, desktop):
        self.desktop = desktop
        self.image = QImage()
        self.request = 0
        self.workers = set()
        self.tasks = set()
        self.palette = Palette(self)
        self.waiting = None
        self.loading = False

    def dismiss(self):
        self.request += 1
        self.image = QImage()
        self.palette.preview.clear()
        self.waiting = None
        self.loading = False

    def background(self, operation, result, failure):
        worker = Worker(operation)
        self.workers.add(worker)
        def finish(fn, *args):
            self.workers.discard(worker)
            fn(*args)
        worker.complete.connect(lambda value: finish(result, value), Qt.ConnectionType.QueuedConnection)
        worker.failed.connect(lambda: finish(failure), Qt.ConnectionType.QueuedConnection)
        QThreadPool.globalInstance().start(worker.run)

    def open(self, name, args):
        self.dismiss()
        self.waiting = None if name in ("screenshot actions", "screenshot capture") else name.split()[1]
        if name == "screenshot capture":
            if args == ["--edit"]:
                self.waiting = "edit"
            self.capture()
            return
        if args:
            self.accept(image_source.read_file(args[1]))
            return
        wayland = SYSTEM == "linux" and QApplication.platformName().startswith("wayland")
        if not wayland:
            image, source = image_source.current()
            if not image.isNull():
                self.accept((image, source))
                return
        self.loading = True
        self.palette.show_image(QImage(), "Looking for the most recent image…", loading=True)
        self.palette.open_menu()
        serial = self.request

        def received(value):
            if serial != self.request:
                return
            # A direct AI command must not silently send an older image.
            # Preview a recovered image and let the user select an action.
            image, label, recovered = value
            if recovered and self.waiting in ("ask", "ask-web", "translate", "extract-text"):
                self.waiting = None
            self.accept((image, label))

        def failed():
            received((QImage(), "Could not read an image. Choose a file or capture a region.", False))

        self.background(lambda: image_source.lookup(wayland=wayland), received, failed)

    def accept(self, result):
        self.loading = False
        image, source = result
        # QImage detaches on write. Keep the immutable source without a second pixel copy.
        self.image = QImage(image)
        if self.waiting and not self.image.isNull():
            self.perform(self.waiting)
        else:
            self.waiting = None
            self.palette.show_image(self.image, source)
            if not self.palette.isVisible():
                self.palette.open_menu()

    def pick(self):
        self.request += 1
        if self.loading:
            self.accept((QImage(), ""))
        from PySide6.QtWidgets import QFileDialog
        path, _ = QFileDialog.getOpenFileName(self.palette, "Choose Image", "", "Images (*.png *.jpg *.jpeg *.webp *.bmp *.gif)")
        if path:
            try:
                self.accept(image_source.read_file(path))
            except ValueError as exc:
                self.desktop.error(str(exc))

    def capture(self):
        self.palette.hide()
        self.request += 1
        serial = self.request
        def done(value):
            if serial == self.request and not value[0].isNull():
                self.accept(value)
                if SYSTEM == "linux":
                    feedback("captured")
        if SYSTEM == "windows":
            from windows import select_region
            select_region(self.desktop, done)
        else:
            self.background(image_source.capture, done, lambda: self.desktop.error("Could not capture a region. Check Screenshot Tools settings."))

    def perform(self, action):
        if self.loading:
            # Keep the first keystroke responsive while the worker reads pixels.
            self.waiting = action
            title = ACTIONS["screenshot " + action][1]["name"]
            self.palette.summary.setText(f"{title} when ready…")
            return
        if self.image.isNull():
            return
        image = self.image
        name = "screenshot " + action
        self.palette.hide()
        self.dismiss()
        try:
            self.desktop.check(name)
            self.desktop.state.recent(name)
            if action in ("edit", "markup", "crop", "redact"):
                from editor import Editor
                self.desktop.show(Editor(image, action))
            elif action == "save":
                from editor import export
                from PySide6.QtWidgets import QFileDialog
                path, _ = QFileDialog.getSaveFileName(None, "Save As", "Screenshot.png", "PNG (*.png);;JPEG (*.jpg *.jpeg)")
                if path:
                    export(image, path)
                    if SYSTEM == "linux":
                        feedback("saved")
            elif action == "path":
                QApplication.clipboard().setText(str(image_source.stage(image)))
                if SYSTEM == "linux" and QApplication.clipboard().ownsClipboard():
                    feedback("path")
            elif action in ("ask", "ask-web", "translate", "extract-text"):
                self.desktop.check("ai providers")
                self.ai_action(action, image)
            elif action == "send":
                self.desktop.check("send file")
                from device_window import Devices
                Devices(None, self.desktop.state, "send file", image=image).exec()
            elif action == "imagegen":
                self.imagegen(image)
        except (OSError, ValueError, RuntimeError) as exc:
            self.desktop.error(str(exc))

    def imagegen(self, image):
        binary = shutil.which("imagegen") or BIN / "imagegen"
        if not Path(binary).is_file():
            raise ValueError("Install the independent ImageGen CLI to use this action.")
        from PySide6.QtWidgets import QInputDialog
        prompt, ok = QInputDialog.getMultiLineText(None, "Edit with ImageGen", "Describe the edit. ImageGen will receive this image and prompt.")
        if not ok or not prompt.strip():
            return
        model, ok = QInputDialog.getText(None, "ImageGen Model", "Model ID from imagegen models")
        if not ok or not model:
            return
        temp = tempfile.TemporaryDirectory()
        folder = Path(temp.name)
        (folder / "prompt.txt").write_text(prompt, encoding="utf8")
        (folder / "image.png").write_bytes(image_source.encode(image))
        self.process([binary, "generate", "--prompt-file", folder / "prompt.txt", "--model", model,
                      "--ref", folder / "image.png", "--json"], temp,
                     lambda text: self.desktop.report("ImageGen result", text))

    def ai_action(self, action, image):
        from providers import engine, resolve, authorize
        state = self.desktop.state
        task = ("translation" if action == "translate" else
                           "ocr" if action == "extract-text" else "vision")
        selected = resolve(state,"screenshot-tools",task)
        if not authorize(state, selected["provider"], "screenshot-tools"):
            return
        if action == "ask-web" and not selected.get("webSearch"):
            raise ValueError("Choose a model with web search in Screenshot Tools.")
        temp = tempfile.TemporaryDirectory()
        path = Path(temp.name) / "region.png"
        path.write_bytes(image_source.encode(image))
        if action == "extract-text":
            def finished(text):
                output = json.loads(text)
                if output["kind"] != "empty":
                    QApplication.clipboard().setText(output["content"])
                    if SYSTEM == "linux" and QApplication.clipboard().ownsClipboard():
                        feedback("text")
                    self.desktop.report("Extracted Text", output["content"])
            args = ["extract", path, "--json"]
        else:
            finished = lambda _: None
            args = ["ask", "--image", path]
            if action == "ask-web":
                args.append("--web")
            if action == "translate":
                args.append("Translate all visible text to English. Keep the original line structure.")
        self.process([*engine(), *args, "--model", selected["alias"]], temp, finished, task)

    def process(self, args, temp, result, task=None):
        proc = QProcess(self.palette)
        from providers import environment
        env = QProcessEnvironment.systemEnvironment()
        if task:
            for key, value in environment(self.desktop.state, task, [args[-1]]).items():
                env.insert(key, value)
        proc.setProcessEnvironment(env)
        self.tasks.add(proc)
        def finished(code, *_):
            if proc not in self.tasks:
                return
            self.tasks.discard(proc)
            temp.cleanup()
            try:
                if code:
                    raise ValueError("The action did not complete. Check the selected provider and its credentials.")
                result(bytes(proc.readAllStandardOutput()).decode("utf-8"))
            except (ValueError, KeyError) as exc:
                self.desktop.error(str(exc))
            proc.deleteLater()
        proc.finished.connect(finished)
        proc.errorOccurred.connect(lambda _: finished(1) if proc.state() == QProcess.ProcessState.NotRunning else None)
        proc.start(str(args[0]), [str(arg) for arg in args[1:]])
