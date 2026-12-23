"""Flattened image editing. Undo frames never leave the editor."""
from __future__ import annotations

import math
from PySide6.QtCore import QPoint, QPointF, QRect, QSize, Qt, Signal, QSaveFile, QIODevice
from PySide6.QtGui import QColor, QFont, QImage, QKeySequence, QPainter, QPen, QShortcut, QTransform
from PySide6.QtWidgets import (QApplication, QCheckBox, QColorDialog, QDialog, QDialogButtonBox,
                               QFileDialog, QFormLayout, QInputDialog, QMainWindow,
                               QMessageBox, QSpinBox, QWidget)


def valid_size(size):
    if min(size.width(), size.height()) <= 0 or size.width() * size.height() > 48_000_000:
        raise ValueError("Choose an image with up to 48 million pixels.")


def flattened(image):
    valid_size(image.size())
    # Allocate fresh pixels to strip source metadata, thumbnails and edit history.
    target = QImage(image.size(), QImage.Format.Format_ARGB32_Premultiplied)
    target.fill(Qt.GlobalColor.transparent)
    painter = QPainter(target)
    painter.drawImage(target.rect(), image)
    painter.end()
    return target


def export(image, path):
    fmt = "JPEG" if str(path).lower().endswith((".jpg", ".jpeg")) else "PNG"
    stream = QSaveFile(str(path))
    if not stream.open(QIODevice.OpenModeFlag.WriteOnly) or not flattened(image).save(stream, fmt) or not stream.commit():
        raise ValueError("The file could not be saved. Choose another destination.")


class Document:
    def __init__(self, image):
        self.image = flattened(image)
        self.history = []
        self.redo_stack = []
        self.number = 1
        self.color = QColor("#eb3f35")
        self.weight = max(3, min(15, round(max(image.width(), image.height()) / 320)))

    def apply(self, image, numbered=False):
        valid_size(image.size())
        self.history.append((self.image, self.number))
        self.image = image
        self.redo_stack.clear()
        if numbered:
            self.number += 1
        while len(self.history) > 1 and (len(self.history) > 30 or sum(item.sizeInBytes() for item, _ in self.history) > 192_000_000):
            self.history.pop(0)

    def undo(self):
        if self.history:
            self.redo_stack.append((self.image, self.number))
            self.image, self.number = self.history.pop()

    def redo(self):
        if self.redo_stack:
            self.history.append((self.image, self.number))
            self.image, self.number = self.redo_stack.pop()

    def rotate(self):
        self.apply(self.image.transformed(QTransform().rotate(90)))

    def resize(self, width, height):
        valid_size(QSize(width, height))
        self.apply(self.image.scaled(width, height, Qt.AspectRatioMode.IgnoreAspectRatio,
                                     Qt.TransformationMode.SmoothTransformation))

    def draw(self, tool, start, end, text=""):
        area = QRect(start, end).normalized().intersected(self.image.rect())
        if area.isEmpty():
            return
        if tool == "Crop":
            self.apply(self.image.copy(area))
            return
        output = self.image.copy()
        blur = None
        if tool == "Blur":
            from PIL import ImageFilter, ImageQt
            blur = ImageQt.toqimage(ImageQt.fromqimage(output.copy(area)).filter(ImageFilter.GaussianBlur(10)))
        pen = QPen(self.color, self.weight, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap)
        painter = QPainter(output)
        try:
            painter.setPen(pen)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing, tool != "Redact")
            if tool == "Arrow":
                painter.drawLine(start, end)
                angle = math.atan2(end.y() - start.y(), end.x() - start.x())
                length = max(15, self.weight * 4)
                for bend in (-0.52, 0.52):
                    painter.drawLine(QPointF(end), QPointF(end.x() - length * math.cos(angle + bend),
                                                            end.y() - length * math.sin(angle + bend)))
            elif tool == "Rectangle":
                painter.drawRect(area)
            elif tool == "Highlight":
                painter.fillRect(area, QColor(255, 224, 0, 112))
            elif tool == "Redact":
                painter.setCompositionMode(QPainter.CompositionMode.CompositionMode_Source)
                painter.fillRect(area, QColor("#111111"))
            elif tool == "Blur":
                painter.drawImage(area, blur)
            elif tool in ("Number", "Text"):
                font = QFont()
                font.setBold(True)
                font.setPixelSize(max(18, 5 * self.weight))
                painter.setFont(font)
                if tool == "Number":
                    radius = font.pixelSize()
                    painter.setBrush(self.color)
                    painter.drawEllipse(start, radius, radius)
                    painter.setPen(QColor("white"))
                    painter.drawText(QRect(start.x() - radius, start.y() - radius, radius * 2, radius * 2),
                                     Qt.AlignmentFlag.AlignCenter, str(self.number))
                else:
                    painter.drawText(start, text)
            else:
                raise ValueError("Unknown editing tool.")
        finally:
            painter.end()
        self.apply(output, tool == "Number")


class Canvas(QWidget):
    changed = Signal()
    def __init__(self, document):
        super().__init__()
        self.document = document
        self.tool = "Arrow"
        self.origin = None
        self.point = None
        self.setAccessibleName("Image canvas")
        self.setMinimumSize(120, 90)
        self.setCursor(Qt.CursorShape.CrossCursor)

    def bounds(self):
        size = self.document.image.size().scaled(self.size(), Qt.AspectRatioMode.KeepAspectRatio)
        dest = QRect(QPoint(), size)
        dest.moveCenter(self.rect().center())
        return dest

    def pixel(self, pos):
        bounds = self.bounds()
        image = self.document.image
        return QPoint(min(image.width() - 1, max(0, int((pos.x() - bounds.left()) * image.width() / bounds.width()))),
                      min(image.height() - 1, max(0, int((pos.y() - bounds.top()) * image.height() / bounds.height()))))

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        painter.drawImage(self.bounds(), self.document.image)
        if self.origin is not None:
            painter.setPen(QPen(self.palette().highlight().color(), 2, Qt.PenStyle.DashLine))
            if self.tool == "Arrow":
                painter.drawLine(self.origin, self.point)
            else:
                painter.drawRect(QRect(self.origin, self.point).normalized())
        painter.end()

    def mousePressEvent(self, event):
        point = event.position().toPoint()
        if event.button() == Qt.MouseButton.LeftButton and self.bounds().contains(point):
            self.origin = self.point = point

    def mouseMoveEvent(self, event):
        if self.origin is not None:
            self.point = event.position().toPoint()
            self.update()

    def mouseReleaseEvent(self, event):
        if self.origin is None:
            return
        first, last = self.pixel(self.origin), self.pixel(event.position())
        self.origin = None
        self.update()
        text = ""
        if self.tool == "Text":
            text, ok = QInputDialog.getText(self, "Add Text", "Text")
            if not ok or not text:
                return
        elif self.tool != "Number" and (first - last).manhattanLength() < 2:
            return
        self.document.draw(self.tool, first, last, text)
        self.changed.emit()


class Editor(QMainWindow):
    def __init__(self, image, action):
        super().__init__()
        self.document = Document(image)
        self.saved = self.document.image.cacheKey()
        self.canvas = Canvas(self.document)
        self.setCentralWidget(self.canvas)
        self.setWindowTitle("Edit Image[*] · Screenshot Tools")
        self.resize(1120, 720)
        tools = self.addToolBar("Mark Up")
        tools.setMovable(False)
        from PySide6.QtGui import QActionGroup
        self.group = QActionGroup(self)
        initial = {"crop": "Crop", "redact": "Redact"}.get(action, "Arrow")
        for name in ("Arrow", "Text", "Rectangle", "Highlight", "Number", "Crop", "Blur", "Redact"):
            item = tools.addAction(name)
            item.setCheckable(True)
            self.group.addAction(item)
            item.triggered.connect(lambda _=False, tool=name: self.select(tool))
            item.setChecked(name == initial)
        tools.addAction("Color", self.choose_color)
        self.addToolBarBreak()
        file = self.addToolBar("Image")
        file.setMovable(False)
        self.undo_button = file.addAction("Undo")
        self.undo_button.setShortcut(QKeySequence.StandardKey.Undo)
        self.undo_button.triggered.connect(lambda: self.change(self.document.undo))
        self.redo_button = file.addAction("Redo")
        self.redo_button.setShortcut(QKeySequence.StandardKey.Redo)
        self.redo_button.triggered.connect(lambda: self.change(self.document.redo))
        file.addAction("Rotate", lambda: self.change(self.document.rotate))
        file.addAction("Resize", self.resize_image)
        file.addSeparator()
        file.addAction("Copy Image", self.copy).setShortcut(QKeySequence.StandardKey.Copy)
        file.addAction("Save As…", self.save).setShortcut(QKeySequence.StandardKey.Save)
        self.canvas.changed.connect(self.refresh)
        self.select(initial)
        if action == "edit":
            QShortcut(QKeySequence("Ctrl+R"), self, activated=self.resize_image)

    def select(self, name):
        self.canvas.tool = name
        self.refresh()

    def choose_color(self):
        color = QColorDialog.getColor(self.document.color, self)
        if color.isValid():
            self.document.color = color

    def change(self, operation):
        operation()
        self.refresh()

    def refresh(self):
        self.canvas.update()
        self.undo_button.setEnabled(bool(self.document.history))
        self.redo_button.setEnabled(bool(self.document.redo_stack))
        mode = self.canvas.tool
        image = self.document.image
        self.setWindowModified(self.saved != image.cacheKey())
        tips = {"Redact": "Cover a region with opaque pixels. Export flattens the image.",
                "Blur": "Blur may reveal details. Use Redact for private information.",
                "Text": "Click to add text.", "Number": "Click to place a numbered marker."}
        self.statusBar().showMessage(f"{image.width()} × {image.height()}    {mode}    {tips.get(mode, 'Drag on the image to apply.')}")

    def resize_image(self):
        dialog = QDialog(self)
        dialog.setWindowTitle("Resize Image")
        form = QFormLayout(dialog)
        width, height = QSpinBox(), QSpinBox()
        for edit, axis, value in ((width, "Width", self.document.image.width()), (height, "Height", self.document.image.height())):
            edit.setRange(1, 48000)
            edit.setValue(value)
            edit.setSuffix(" px")
            form.addRow(axis, edit)
        lock = QCheckBox("Keep aspect ratio")
        lock.setChecked(True)
        form.addRow(lock)
        ratio = width.value() / height.value()

        def adjust(target, value):
            if lock.isChecked():
                target.blockSignals(True)
                target.setValue(round(value))
                target.blockSignals(False)
        width.valueChanged.connect(lambda n: adjust(height, n / ratio))
        height.valueChanged.connect(lambda n: adjust(width, n * ratio))
        controls = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        controls.accepted.connect(dialog.accept)
        controls.rejected.connect(dialog.reject)
        form.addRow(controls)
        if dialog.exec():
            try:
                self.change(lambda: self.document.resize(width.value(), height.value()))
            except ValueError as error:
                QMessageBox.warning(self, "Resize", str(error))

    def copy(self):
        QApplication.clipboard().setImage(flattened(self.document.image))
        if QApplication.clipboard().ownsClipboard():
            from capture_settings import feedback
            feedback("copied")
        self.statusBar().showMessage("Copied the flattened image.")

    def save(self):
        path, _ = QFileDialog.getSaveFileName(self, "Save As", "Screenshot.png", "PNG (*.png);;JPEG (*.jpg *.jpeg)")
        if path:
            try:
                export(self.document.image, path)
                from capture_settings import feedback
                feedback("saved")
                self.saved = self.document.image.cacheKey()
                self.refresh()
                return True
            except ValueError as error:
                QMessageBox.warning(self, "Save", str(error))
        return False

    def closeEvent(self, event):
        if self.isWindowModified():
            button = QMessageBox.StandardButton
            choice = QMessageBox.question(self, "Unsaved edits", "Save the edited image before closing?",
                                           button.Save | button.Discard | button.Cancel, button.Cancel)
            if choice == button.Cancel or choice == button.Save and not self.save():
                event.ignore()
                return
        super().closeEvent(event)
