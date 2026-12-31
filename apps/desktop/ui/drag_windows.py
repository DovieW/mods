"""Tray-owned Windows mouse listener. No keyboard hook or event history."""

import ctypes as c
import threading
from ctypes import wintypes as w


def bounds(rect, start, point, resize, minimum):
    left, top, right, bottom = rect
    dx, dy = point[0] - start[0], point[1] - start[1]
    if not resize:
        return left + dx, top + dy, right - left, bottom - top
    if start[0] * 2 < left + right:
        left = min(left + dx, right - minimum[0])
    else:
        right = max(right + dx, left + minimum[0])
    if start[1] * 2 < top + bottom:
        top = min(top + dy, bottom - minimum[1])
    else:
        bottom = max(bottom + dy, top + minimum[1])
    return left, top, right - left, bottom - top


class Mouse(c.Structure):
    _fields_ = [
        ("pt", w.POINT),
        ("data", w.DWORD),
        ("flags", w.DWORD),
        ("time", w.DWORD),
        ("extra", c.c_size_t),
    ]


class Listener:
    def __init__(self):
        self.thread = None
        self.modifier = None
        self.drag = None
        self.ready = threading.Event()
        self.user = c.WinDLL("user32", use_last_error=True)
        handle = w.HWND
        self.callback = c.WINFUNCTYPE(c.c_ssize_t, c.c_int, w.WPARAM, w.LPARAM)(
            self.mouse
        )
        for name, result, args in (
            (
                "SetWindowsHookExW",
                handle,
                [c.c_int, type(self.callback), handle, w.DWORD],
            ),
            ("UnhookWindowsHookEx", w.BOOL, [handle]),
            ("CallNextHookEx", c.c_ssize_t, [handle, c.c_int, w.WPARAM, w.LPARAM]),
            ("WindowFromPoint", handle, [w.POINT]),
            ("GetAncestor", handle, [handle, w.UINT]),
            ("GetWindowLongW", w.LONG, [handle, c.c_int]),
            ("GetWindowRect", w.BOOL, [handle, c.POINTER(w.RECT)]),
            ("GetClassNameW", c.c_int, [handle, w.LPWSTR, c.c_int]),
            ("GetAsyncKeyState", c.c_short, [c.c_int]),
            ("SetWindowPos", w.BOOL, [handle, handle, *([c.c_int] * 4), w.UINT]),
            ("GetWindowThreadProcessId", w.DWORD, [handle, c.POINTER(w.DWORD)]),
        ):
            api = getattr(self.user, name)
            api.argtypes, api.restype = args, result

    def update(self, modifier):
        self.modifier = modifier
        if not modifier:
            self.stop()
        elif not self.thread or not self.thread.is_alive():
            self.ready.clear()
            self.thread = threading.Thread(target=self.listen, daemon=True)
            self.thread.start()
            if not self.ready.wait(2) or not self.hook:
                self.stop()
                raise ValueError("Windows could not start Window Drag. Try again.")

    def stop(self):
        self.modifier = None
        if self.thread and self.thread.is_alive():
            self.user.PostThreadMessageW(self.thread.native_id, 0x12, 0, 0)
            self.thread.join(timeout=2)
        self.drag = None

    def listen(self):
        msg = w.MSG()
        self.user.PeekMessageW(c.byref(msg), None, 0, 0, 0)
        self.hook = self.user.SetWindowsHookExW(14, self.callback, None, 0)
        self.ready.set()
        if not self.hook:
            return
        try:
            while self.user.GetMessageW(c.byref(msg), None, 0, 0) > 0:
                self.user.DispatchMessageW(c.byref(msg))
        finally:
            self.user.UnhookWindowsHookEx(self.hook)
            self.hook = None

    def mouse(self, code, event, data):
        if code == 0 and self.modifier and (self.drag or event in (0x201, 0x204)):
            try:
                item = Mouse.from_address(data)
                if not item.flags & 1 and self.handle(event, item.pt):
                    return 1
            except (OSError, ValueError, OverflowError, c.ArgumentError):
                self.drag = None
        return self.user.CallNextHookEx(None, code, event, data)

    def handle(self, event, pt):
        u = self.user
        point = pt.x, pt.y
        if self.drag:
            hwnd, owner, rect, start, button, minimum = self.drag
            if event == button + 1:
                self.drag = None
                return True
            if event != 0x200:
                return False
            if (
                not u.GetAsyncKeyState(2 if button == 0x204 else 1) & 0x8000
                or u.GetWindowThreadProcessId(hwnd, None) != owner
            ):
                self.drag = None
                return False
            size = bounds(rect, start, point, button == 0x204, minimum)
            # Async, keep Z order and focus. Moving must not resize.
            flags = 0x4014 | (1 if button == 0x201 else 0)
            if not u.SetWindowPos(hwnd, None, *size, flags):
                self.drag = None
            return True

        def down(key):
            return bool(u.GetAsyncKeyState(key) & 0x8000)

        alt, meta = down(0x12), down(0x5B) or down(0x5C)
        if alt == meta or down(0x11) or down(0x10):
            return False
        if self.modifier != ("Alt" if alt else "Meta"):
            return False
        hwnd = u.GetAncestor(u.WindowFromPoint(pt), 2)
        style = u.GetWindowLongW(hwnd, -16)
        if not hwnd or style & 0x29000000 or not style & 0x10000000:
            return False  # Minimized, maximized, disabled or hidden.
        if event == 0x204 and not style & 0x40000:
            return False
        name = c.create_unicode_buffer(256)
        if not u.GetClassNameW(hwnd, name, len(name)) or name.value in (
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "#32768",
        ):
            return False
        r = w.RECT()
        if not u.GetWindowRect(hwnd, c.byref(r)):
            return False
        rect = r.left, r.top, r.right, r.bottom
        minimum = u.GetSystemMetrics(34), u.GetSystemMetrics(35)
        self.drag = (
            hwnd,
            u.GetWindowThreadProcessId(hwnd, None),
            rect,
            point,
            event,
            minimum,
        )
        # A reserved non-character key prevents opening Start or the Alt menu.
        u.keybd_event(0xE8, 0, 0, 0)
        u.keybd_event(0xE8, 0, 2, 0)
        return True
