"""Single instance GUI activation. The IPC surface can only display local views."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time

from catalog import ACTIONS, MODS, SYSTEM
from state import State, DATA, private

SHELL = {"home", "settings", "ai settings", "clipboard history", "background", "can-restart"}
IMAGES = {key for key in ACTIONS if key.startswith("screenshot ")}
LIMIT = 8192


def address():
    identity = hashlib.sha256(str(DATA.absolute()).encode()).hexdigest()[:14]
    if os.name == "nt":
        return "doview-mods-" + identity
    return str(Path(os.environ.get("XDG_RUNTIME_DIR", DATA)) / ("mods-" + identity + ".sock"))


def request(name, args):
    if name not in SHELL | IMAGES or not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        raise ValueError("Unknown activation.")
    if name == "screenshot capture" and args == ["--edit"]:
        return {"action": name, "args": args}
    if name in IMAGES and args:
        if len(args) != 2 or args[0] != "--file":
            raise ValueError("Use --file PATH to select an image.")
        file = Path(args[1]).expanduser()
        if not file.is_file():
            raise ValueError("Image file not found.")
        args = ["--file", str(file.resolve())]
    elif args and not (name == "settings" and len(args) == 1 and args[0] in MODS):
        raise ValueError("Invalid settings page.")
    return {"action": name, "args": args}


def verify(message, secret):
    if len(message) > LIMIT:
        raise ValueError("Too large")
    data = json.loads(message)
    if not isinstance(data, dict) or set(data) != {"token", "action", "args"}:
        raise ValueError("Invalid request")
    if not secrets.compare_digest(data["token"], secret):
        raise ValueError("Different login")
    return request(data["action"], data["args"])


def contact(params):
    try:
        token = (DATA / ".ui-token").read_text(encoding="ascii")
        wire = json.dumps({**params, "token": token}).encode() + b"\n"
        if len(wire) > LIMIT:
            raise ValueError("Activation request too large.")
        if SYSTEM == "linux":
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(2)
                client.connect(address())
                client.sendall(wire)
                result = client.recv(10)
        else:
            from PySide6.QtNetwork import QLocalSocket
            client = QLocalSocket()
            client.connectToServer(address())
            if not client.waitForConnected(250):
                return False
            client.write(wire)
            client.flush()
            if not client.waitForReadyRead(5000):
                raise ValueError("Activation unconfirmed.")
            result = bytes(client.readAll())
        if result.strip() != b"ok":
            raise ValueError("Activation declined. Check mod availability.")
        return True
    except (FileNotFoundError, ConnectionRefusedError):
        return False


def activate(name, args):
    params = request(name, args)
    if contact(params):
        return
    if name == "background":
        return serve()
    kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    child = subprocess.Popen([sys.executable, "-I", "-B", "-X", "utf8", str(Path(__file__).with_name("main.py")), "--background"],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)
    # A cold Windows launch can include security scanning of the bundled runtime.
    for _ in range(480 if SYSTEM == "windows" else 120):
        if contact(params):
            return
        if child.poll() not in (None, 0):
            break
        time.sleep(0.025)
    raise ValueError("Cannot start Desktop Mods. Check the graphical session or run mods --background.")


def serve():
    from PySide6.QtCore import QLockFile, QTimer
    from PySide6.QtGui import QIcon
    from PySide6.QtNetwork import QLocalServer
    from PySide6.QtWidgets import QApplication
    from catalog import SHARED
    from desktop import Desktop
    from shortcuts import install_listener
    from tray import install_tray
    app = QApplication(["mods"])
    app.setApplicationName("Dovie's Desktop Mods")
    app.setOrganizationName("DovieW")
    app.setDesktopFileName("io.github.doview.mods")
    app.setQuitOnLastWindowClosed(False)
    app.setWindowIcon(QIcon(str(SHARED / "design/brand/lifeops-soft-compass.png")))
    private(DATA)
    lock = QLockFile(str(DATA / "ui.lock"))
    lock.setStaleLockTime(0)
    if not lock.tryLock(0):
        return
    service = QLocalServer(app)
    service.setSocketOptions(QLocalServer.SocketOption.UserAccessOption)
    service.setMaxPendingConnections(8)
    if os.name != "nt":
        QLocalServer.removeServer(address())
    if not service.listen(address()):
        raise ValueError("Local activation unavailable.")
    desktop = Desktop(State())
    secret = secrets.token_hex(32)
    clients = set()

    def accept():
        while service.hasPendingConnections():
            client = service.nextPendingConnection()
            clients.add(client)
            client.setReadBufferSize(LIMIT + 1)
            client.disconnected.connect(lambda conn=client: clients.discard(conn))
            client.disconnected.connect(client.deleteLater)
            client.readyRead.connect(lambda conn=client: receive(conn))
            timer = QTimer(client)
            timer.setSingleShot(True)
            timer.timeout.connect(client.abort)
            timer.start(2500)
            if client.bytesAvailable():
                receive(client)

    def receive(client):
        if not client.canReadLine() and client.bytesAvailable() <= LIMIT:
            return
        try:
            params = verify(bytes(client.readAll()), secret)
            desktop.check(params["action"])
            if params["action"] == "home":
                # Acknowledge the catalog only after Qt has shown it.
                desktop.present(**params)
                if desktop.window is None or not desktop.window.isVisible():
                    raise ValueError("Catalog unavailable")
            if params["action"] == "can-restart":
                if desktop.images.workers or desktop.images.tasks or any(
                        window.isVisible() for window in app.topLevelWidgets()):
                    raise ValueError("Active window or action")
        except (OSError, ValueError, TypeError, KeyError):
            client.write(b"no\n")
        else:
            client.write(b"ok\n")
            if params["action"] not in ("home", "can-restart"):
                QTimer.singleShot(0, lambda: desktop.present(**params))
        client.flush()
        client.disconnectFromServer()

    service.newConnection.connect(accept)
    desktop.listener = install_listener(app, desktop)
    if SYSTEM == "windows":
        desktop.present("background", [])
    desktop.tray, desktop.tray_menu = install_tray(app, desktop)
    token = DATA / ".ui-token"
    temp = DATA / (".ui-token-" + secrets.token_hex(6))
    with temp.open("x", encoding="ascii") as output:
        output.write(secret)
    temp.replace(token)
    try:
        return app.exec()
    finally:
        token.unlink(missing_ok=True)
        service.close()
        lock.unlock()
