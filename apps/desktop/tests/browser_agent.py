"""Exercise the desktop broker's authorization and framed stdio contract."""
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile

exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    env = {**os.environ, "HOME": directory, "XDG_CONFIG_HOME": directory, "LOCALAPPDATA": directory}
    folder = (root / "Browser Mods/Helper" if os.name == "nt"
              else root / "google-chrome/NativeMessagingHosts")
    folder.mkdir(parents=True)
    origin = "chrome-extension://heohbljjdnlklnheaohejlgkakcbfdhe/"
    (folder / "com.doview.browser_mods.json").write_text(json.dumps({"allowed_origins": [origin]}))
    token = "a" * 64
    process = subprocess.Popen([exe, origin], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def send(value):
        content = json.dumps(value).encode()
        process.stdin.write(struct.pack("@I", len(content)) + content)
        process.stdin.flush()

    def receive():
        size, = struct.unpack("@I", process.stdout.read(4))
        return json.loads(process.stdout.read(size))

    try:
        send({"action": "browser-agent", "protocol": 1, "token": token})
        port = receive()["port"]
        with socket.create_connection(("127.0.0.1", port), timeout=5) as bad:
            bad.sendall(b'{"token":"invalid","action":"list_tools"}\n')
            assert bad.recv(1) == b""
        with socket.create_connection(("127.0.0.1", port), timeout=5) as good:
            good.sendall(json.dumps({"token": token, "action": "list_tools"}).encode() + b"\n")
            assert receive() == {"action": "list_tools"}
            send({"ok": False, "error": "Approval required"})
            assert json.loads(good.makefile("rb").readline()) == {"ok": False, "error": "Approval required"}
        process.stdin.close()
        assert process.wait(timeout=6) == 0
        with socket.socket() as probe:
            assert probe.connect_ex(("127.0.0.1", port)) != 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
