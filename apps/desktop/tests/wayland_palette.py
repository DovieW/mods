"""Check the installed palette against a private compositor and CopyQ session."""
from __future__ import annotations

import os
from pathlib import Path
import secrets
import shlex
import shutil
import subprocess
import sys
import tempfile
import time


def run(*args, data=None):
    return subprocess.run(args, input=data, capture_output=True, check=True, timeout=5).stdout


def exercise(package, folder):
    if (Path.home() != folder or os.environ.get("XDG_RUNTIME_DIR") != str(folder)
            or os.environ.get("WAYLAND_DISPLAY") != "palette-test" or "DISPLAY" in os.environ
            or "WAYLAND_SOCKET" in os.environ):
        raise RuntimeError("A private Wayland session is required.")
    sys.path.insert(0, str(package / "ui"))
    from PySide6.QtCore import Qt
    from PySide6.QtDBus import QDBusConnection, QDBusMessage
    from PySide6.QtGui import QColor, QImage
    from PySide6.QtTest import QTest
    from PySide6.QtWidgets import QApplication
    from desktop import Desktop, State
    from editor import Editor
    import image_source
    from shortcuts import install_listener, set_shortcut

    def wait(condition, label):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            QTest.qWait(10)
            if condition():
                return
        raise RuntimeError(label)

    server = subprocess.Popen(
        ["kwin_wayland", "--virtual", "--no-lockscreen", "--socket", "palette-test"]
    )
    processes = [server]
    try:
        for _ in range(100):
            if (folder / "palette-test").is_socket():
                break
            if server.poll() is not None:
                raise RuntimeError("Virtual KWin stopped")
            time.sleep(0.05)
        if not (folder / "palette-test").is_socket():
            raise RuntimeError("Virtual KWin did not start")
        app = QApplication(["mods"])
        app.setQuitOnLastWindowClosed(False)
        assert app.platformName() == "wayland"
        desktop = Desktop(State())
        desktop.listener = install_listener(app, desktop)
        menu = desktop.images.palette
        bus = QDBusConnection.sessionBus()
        assert bus.interface().isServiceRegistered("io.github.doview.mods").value()
        wait(lambda: run("qdbus6", "org.kde.KWin", "/Scripting",
                         "org.kde.kwin.Scripting.isScriptLoaded", "mods-image-actions").strip() == b"true",
             "Image Actions KWin package is not loaded")
        set_shortcut(desktop.state, "Meta+Alt+I")
        copyq = folder / ".local/bin/copyq"
        processes.append(subprocess.Popen([copyq]))

        def ready():
            try:
                return bool(run(copyq, "tab"))
            except subprocess.SubprocessError:
                return False

        wait(ready, "Disposable CopyQ server did not start")
        run(copyq, "disable")
        tab = run(copyq, "config", "clipboard_tab").strip().decode()
        image = QImage(640, 480, QImage.Format.Format_RGB32)
        image.fill(QColor("teal"))
        run(copyq, "tab", tab, "write", "image/png", "-", data=image_source.encode(image))
        assert image_source.history()[0].pixelColor(4, 4) == QColor("teal")

        def copy(kind, value):
            process = subprocess.Popen(["wl-copy", "--foreground", "--type", kind], stdin=subprocess.PIPE)
            processes.append(process)
            process.stdin.write(value)
            process.stdin.close()

            def offered():
                try:
                    return kind.encode() in run("wl-paste", "--list-types").splitlines()
                except subprocess.SubprocessError:
                    return False

            wait(offered, "Synthetic clipboard offer did not appear")

        def activate(color):
            request = QDBusMessage.createMethodCall(
                "org.kde.kglobalaccel", "/component/kwin",
                "org.kde.kglobalaccel.Component", "invokeShortcut",
            )
            request.setArguments(["mods-image-actions"])
            assert bus.call(request).type() == QDBusMessage.MessageType.ReplyMessage
            wait(lambda: menu.isVisible() and not desktop.images.image.isNull(), "Missing image")
            assert desktop.images.image.pixelColor(4, 4) == QColor(color)
            wait(lambda: app.focusWidget() is menu.list, "Image shortcuts did not receive focus")

        image.fill(QColor("magenta"))
        copy("image/png", image_source.encode(image))
        activate("magenta")
        assert "Clipboard image" in menu.summary.text()
        QTest.keyClick(menu.list, Qt.Key.Key_Escape)
        wait(lambda: not menu.isVisible(), "Escape did not dismiss Image Actions")
        assert desktop.images.image.isNull()
        text = b"Keep this newer text"
        copy("text/plain", text)
        activate("teal")
        assert "CopyQ history" in menu.summary.text()
        QTest.keyClick(menu.list, Qt.Key.Key_C)
        wait(lambda: any(isinstance(w, Editor) for w in desktop.dialogs), "Crop did not open")
        assert run("wl-paste", "-n", "--type", "text/plain") == text
        for window in list(desktop.dialogs):
            window.close()
        run(copyq, "exit")
        print("Wayland passed live image precedence, CopyQ history, Escape, crop and text preservation.")
    finally:
        for process in reversed(processes):
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def isolated(package):
    binary = shutil.which("copyq")
    if not binary:
        raise RuntimeError("This integration check needs CopyQ.")
    with tempfile.TemporaryDirectory(prefix="palette-") as name:
        folder = Path(name)
        shutil.copytree(package / "platforms/linux/kwin/mods-image-actions",
                        folder / "kwin/scripts/mods-image-actions")
        (folder / "kwinrc").write_text("[Plugins]\nmods-image-actionsEnabled=true\n")
        wrapper = folder / ".local/bin/copyq"
        wrapper.parent.mkdir(parents=True)
        session = "mods" + secrets.token_hex(6)
        wrapper.write_text(f'#!/bin/sh\nexec {shlex.quote(binary)} --session {session} "$@"\n')
        wrapper.chmod(0o700)
        env = dict(HOME=name, XDG_RUNTIME_DIR=name, XDG_DATA_HOME=name,
                   XDG_CONFIG_HOME=name, XDG_CACHE_HOME=name, XDG_STATE_HOME=name,
                   DBUS_SYSTEM_BUS_ADDRESS="unix:path=" + name + "/none", LANG="C.UTF-8",
                   XDG_SESSION_TYPE="wayland", WAYLAND_DISPLAY="palette-test",
                   QT_QPA_PLATFORM="wayland", PATH=str(wrapper.parent) + ":/usr/bin:/bin")
        subprocess.run(["dbus-run-session", "--", package / "runtime/bin/python3",
                        "-I", "-B", Path(__file__).resolve(), package, name], env=env, check=True)


if __name__ == "__main__":
    if len(sys.argv) == 2:
        isolated(Path(sys.argv[1]).resolve())
    elif len(sys.argv) == 3:
        exercise(Path(sys.argv[1]), Path(sys.argv[2]))
    else:
        sys.exit("Usage: python3 tests/wayland_palette.py EXTRACTED_PACKAGE")
