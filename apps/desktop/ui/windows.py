"""Interactive Windows integration. No service runs in the system desktop."""
import ctypes
from ctypes import wintypes
import os
import subprocess
import sys
import time

from PySide6.QtCore import QAbstractNativeEventFilter, QLockFile, QRect, Qt, QTimer
from PySide6.QtGui import QColor, QImage, QPainter, QPen
from PySide6.QtWidgets import QApplication, QDialog
from catalog import COMPONENTS, HOST
from state import DATA, State, private

KEY_ID = 0x4136
MODIFIERS = {"Alt": 1, "Ctrl": 2, "Shift": 4, "Meta": 8}
API = ctypes.WinDLL("user32", use_last_error=True) if os.name == "nt" else None


def hotkey_args(sequence):
    parts = sequence.split("+")
    return 0x4000 | sum(MODIFIERS[key] for key in parts[:-1]), ord(parts[-1])


def change_hotkey(sequence):
    if State().get("shortcut", "Meta+Alt+I") == sequence:
        return
    if not API.RegisterHotKey(None, KEY_ID + 1, *hotkey_args(sequence)):
        raise ValueError("Already assigned or reserved by Windows. Select another shortcut.")
    API.UnregisterHotKey(None, KEY_ID + 1)


class Hotkey(QAbstractNativeEventFilter):
    def __init__(self, app, desktop):
        super().__init__()
        self.desktop = desktop
        self.current = None
        self.update()
        app.installNativeEventFilter(self)
        app.aboutToQuit.connect(self.unregister)

    def unregister(self):
        if self.current:
            API.UnregisterHotKey(None, KEY_ID)
            self.current = None

    def update(self):
        requested = self.desktop.state.get("shortcut", "Meta+Alt+I")
        if requested == self.current:
            return
        self.unregister()
        if API.RegisterHotKey(None, KEY_ID, *hotkey_args(requested)):
            self.current = requested
        else:
            self.desktop.error("Image Actions shortcut unavailable. Choose another in Keyboard Shortcuts.")

    def nativeEventFilter(self, event_type, message):
        msg = wintypes.MSG.from_address(int(message))
        if msg.message == 0x0312 and msg.wParam == KEY_ID:
            if self.desktop.state.enabled("screenshot-tools"):
                QTimer.singleShot(0, lambda: self.desktop.present("screenshot actions", []))
            return True, 0
        return False, 0


def history_image():
    run = subprocess.run([HOST, "clipboard-history-image"], capture_output=True, timeout=4,
                         creationflags=subprocess.CREATE_NO_WINDOW)
    return QImage.fromData(run.stdout) if not run.returncode else QImage()


class Region(QDialog):
    def __init__(self, screen, done):
        super().__init__(None, Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.setWindowTitle("Select a region · Escape to cancel")
        self.setCursor(Qt.CursorShape.CrossCursor)
        self.setGeometry(screen.geometry())
        self.original = screen.grabWindow(0)
        self.origin = None
        self.rect_to_copy = QRect()
        self.done_callback = done

    def paintEvent(self, _):
        painter = QPainter(self)
        painter.drawPixmap(self.rect(), self.original)
        painter.fillRect(self.rect(), QColor(0, 0, 0, 90))
        if not self.rect_to_copy.isEmpty():
            painter.setClipRect(self.rect_to_copy)
            painter.drawPixmap(self.rect(), self.original)
            painter.setClipping(False)
            painter.setPen(QPen(self.palette().highlight().color(), 2))
            painter.drawRect(self.rect_to_copy)
        painter.end()

    def mousePressEvent(self, event):
        if event.button() != Qt.MouseButton.LeftButton:
            self.reject()
            return
        self.origin = event.position().toPoint()

    def mouseMoveEvent(self, event):
        if self.origin is not None:
            self.rect_to_copy = QRect(self.origin, event.position().toPoint()).normalized().intersected(self.rect())
            self.update()

    def mouseReleaseEvent(self, event):
        self.mouseMoveEvent(event)
        rect = self.rect_to_copy
        if min(rect.width(), rect.height()) < 3:
            self.reject()
            return
        ratio = self.original.devicePixelRatio()
        cropped = self.original.copy(QRect(rect.topLeft() * ratio, rect.size() * ratio)).toImage()
        cropped.setDevicePixelRatio(1)
        self.accept()
        self.done_callback((cropped, "Region capture"))


def select_region(desktop, done):
    from PySide6.QtGui import QCursor
    screen = QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen()
    desktop.show(Region(screen, done))


def paste(cancel):
    """Preview and deliberate user approval are mandatory. Only one sender per login."""
    sys.path.insert(0, str(COMPONENTS / "safe-keystroke-paste/src"))
    from safe_keystroke_paste.ui import PreviewDialog
    from safe_keystroke_paste.validation import validate_text
    private(DATA)
    lock = QLockFile(str(DATA / "paste.lock"))
    cancelled = DATA / "cancel-paste"
    if cancel:
        if not lock.tryLock(0):
            cancelled.touch()
        else:
            lock.unlock()
        return
    if not lock.tryLock(0):
        raise ValueError("Another paste is active.")
    try:
        cancelled.unlink(missing_ok=True)
        app = QApplication.instance() or QApplication(["Safe Keystroke Paste"])
        review = PreviewDialog(app.clipboard().text(), 500)
        if review.exec() != QDialog.DialogCode.Accepted:
            return
        text = validate_text(review.text())
        review.hide()
        app.processEvents()
        time.sleep(0.5)
        API.GetForegroundWindow.restype = wintypes.HWND
        target = API.GetForegroundWindow()
        if not target:
            return
        for char in text:
            if cancelled.exists() or target != API.GetForegroundWindow():
                return
            send_character(char)
            time.sleep(0.015)
    finally:
        cancelled.unlink(missing_ok=True)
        lock.unlock()


class Keyboard(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class Mouse(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG), ("data", wintypes.DWORD),
                ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class Payload(ctypes.Union):
    _fields_ = [("ki", Keyboard), ("mi", Mouse)]


class Input(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("data", Payload)]


def send_character(ch):
    import struct
    units = list(struct.iter_unpack("<H", ch.encode("utf-16-le")))
    frames = [Input(1, Payload(ki=Keyboard(0, unit, flags, 0, 0))) for (unit,) in units for flags in (4, 6)]
    array = (Input * len(frames))(*frames)
    if API.SendInput(len(frames), array, ctypes.sizeof(Input)) != len(frames):
        raise ValueError("Windows declined keyboard input. No retry was sent.")
