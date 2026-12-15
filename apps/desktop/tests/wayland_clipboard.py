"""Run under dbus-run-session. Uses a private KDE Wayland socket and no Chrome."""
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
import zlib

app = str(Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as root:
    env = {**os.environ, "XDG_RUNTIME_DIR": root, "XDG_DATA_HOME": root,
           "HOME": root, "XDG_CONFIG_HOME": root, "XDG_SESSION_TYPE": "wayland",
           "WAYLAND_DISPLAY": "desktop-mods-test", "QT_QPA_PLATFORM": "wayland"}
    env.pop("WAYLAND_SOCKET", None)
    with tempfile.TemporaryFile() as log:
        compositor = subprocess.Popen(
            ["/usr/bin/kwin_wayland", "--virtual", "--no-lockscreen", "--socket", "desktop-mods-test"],
            env=env, stdout=log, stderr=log,
        )
        try:
            for _ in range(100):
                if Path(root, "desktop-mods-test").exists():
                    break
                assert compositor.poll() is None, "nested KWin exited"
                time.sleep(0.1)
            def copy(kind, path):
                subprocess.run([app, "remote", "local", "copy", kind, path],
                               check=True, env=env, timeout=10, stderr=log)
            def read(kind):
                return subprocess.check_output(
                    ["/usr/bin/wl-paste", "--no-newline", "--type", kind], env=env, timeout=10)
            source = Path(root, "send.txt")
            source.write_text("Desktop Mods – שלום 👋\nsecond line", encoding="utf-8")
            copy("text", source)
            assert read("text/plain") == source.read_bytes()
            copy("file", source)
            assert read("text/uri-list").strip() == source.as_uri().encode()
            assert read("application/x-kde4-urilist").strip() == source.as_uri().encode()
            def chunk(label, data):
                return struct.pack(">I", len(data)) + label + data + struct.pack(">I", zlib.crc32(label + data))
            png = Path(root, "red.png")
            png.write_bytes(b"\x89PNG\r\n\x1a\n" +
                            chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)) +
                            chunk(b"IDAT", zlib.compress(b"\0\xff\0\0\xff")) +
                            chunk(b"IEND", b""))
            copy("image", png)
            assert read("image/png").startswith(b"\x89PNG\r\n\x1a\n")
            print("Nested KDE Wayland passed UTF-8, PNG, and native file clipboard offers with Chrome closed.")
            if "--capture-chords" in sys.argv:
                listener = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
                listener.bind(str(Path(root, ".ydotool_socket")))
                os.chmod(Path(root, ".ydotool_socket"), 0o600)
                listener.settimeout(5)
                event = struct.Struct("@llHHi")
                for flags, expected in [
                    ([], [(29, 1), (47, 1), (47, 0), (29, 0)]),
                    (["--shift"], [(29, 1), (42, 1), (47, 1), (47, 0), (42, 0), (29, 0)]),
                ]:
                    with subprocess.Popen([app, "remote", "local", "paste", "text", *flags, source],
                                          env=env, stdout=log, stderr=log) as paste:
                        events = [event.unpack(listener.recv(event.size))
                                  for _ in range(2 * len(expected))]
                        assert paste.wait(timeout=5) == 0
                        listener.setblocking(False)
                        try:
                            events.append(event.unpack(listener.recv(event.size)))
                        except BlockingIOError:
                            pass
                        finally:
                            listener.settimeout(5)
                    keys = [(code, value) for _, _, kind, code, value in events if kind == 1]
                    assert keys == expected, keys
                listener.close()
                print("Both single paste chords matched the ydotool wire events, with no real keyboard device attached.")
        finally:
            compositor.terminate()
            try:
                compositor.wait(timeout=5)
            except subprocess.TimeoutExpired:
                compositor.kill()
                compositor.wait()
