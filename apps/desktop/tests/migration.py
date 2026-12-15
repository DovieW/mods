"""Browser-host ABI and rollback check without touching Chrome or the real profile."""
import json
import os
from pathlib import Path
import shutil
import socket
import time
import uuid
import struct
import subprocess
import sys
import tempfile

exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    env = {**os.environ, "HOME": directory, "XDG_CONFIG_HOME": directory, "LOCALAPPDATA": directory}
    if os.name == "nt":
        old = host_dir = root / "Browser Mods/Helper"
        suffix = ".exe"
    else:
        old = root / ".local/lib/browser-mods"
        host_dir = root / "google-chrome/NativeMessagingHosts"
        suffix = ""
    old.mkdir(parents=True)
    previous = old / f"browser-mods-helper{suffix}"
    shutil.copy2(exe, previous)
    folder = root / "desktop-mods"
    folder.mkdir()
    current = folder / f"desktop-mods{suffix}"
    shutil.copy2(exe, current)
    (folder / f"browser-mods-ai{suffix}").write_text("migration-only fixture")
    manifest = host_dir / "com.doview.browser_mods.json"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    origin = "chrome-extension://heohbljjdnlklnheaohejlgkakcbfdhe/"
    original = {"name":"com.doview.browser_mods","type":"stdio","path":str(previous),
                "allowed_origins":[origin],"description":"Browser Mods desktop helper"}
    original_bytes = json.dumps(original, indent=3).encode()
    manifest.write_bytes(original_bytes)
    settings = old / "performance/settings.json"
    settings.parent.mkdir()
    settings.write_bytes(b"existing browser settings")
    subprocess.run([current,"browser-host","migrate"],env=env,check=True)
    assert json.loads(manifest.read_bytes()) == {**original,"path":str(current)}
    frame = b'{"action":"status"}'
    result = subprocess.run([current,origin],input=struct.pack("@I",len(frame))+frame,
                            capture_output=True,env=env,check=True).stdout
    assert struct.unpack("@I",result[:4])[0] == len(result[4:])
    reply = json.loads(result[4:])
    assert reply["ok"] and reply["version"] == "0.6.3"
    assert subprocess.run([current,"chrome-extension://"+"a"*32+"/"],capture_output=True,env=env).returncode != 0
    # A private, short-lived native connection carries only a challenge,
    # a field token and the local rule. It must go away when the editor blurs.
    data_root = root / "fixture"
    data_root.mkdir()
    private = {**env, "XDG_DATA_HOME": str(data_root)}
    if os.name == "nt":
        data_root = root
    proc = subprocess.Popen([current, origin], env=private, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    def write(value):
        body = json.dumps(value).encode()
        proc.stdin.write(struct.pack("@I", len(body)) + body)
        proc.stdin.flush()
    try:
        write({"action": "dictation-focus", "protocol": 1})
        registry = data_root / "desktop-mods/focused-browser"
        for _ in range(150):
            entries = list(registry.glob("*"))
            if len(entries) == 1 and entries[0].stat().st_size == 32:
                break
            time.sleep(.02)
        entry, = entries
        with socket.create_connection(("127.0.0.1", int(entry.name.split("-")[0])), timeout=2) as client:
            client.sendall(entry.read_bytes() + bytes([1]))
            length, = struct.unpack("@I", proc.stdout.read(4))
            query = json.loads(proc.stdout.read(length))
            assert query["phase"] == "paste" and set(query) == {"id", "phase"}
            answer = {"field": str(uuid.uuid4()), "rule": "paste"}
            write({"id": query["id"], "answer": answer})
            with client.makefile("rb") as result:
                assert json.load(result) == answer
        proc.stdin.close()
        assert proc.wait(timeout=5) == 0 and not entry.exists()
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    next_folder = root / "desktop-mods-new"
    next_folder.mkdir()
    upgraded = next_folder / f"desktop-mods{suffix}"
    shutil.copy2(exe, upgraded)
    (next_folder / f"browser-mods-ai{suffix}").write_text("migration-only fixture")
    subprocess.run([upgraded,"browser-host","migrate"], env=env, check=True)
    assert json.loads(manifest.read_bytes()) == {**original,"path":str(upgraded)}
    subprocess.run([upgraded,"browser-host","rollback"],env=env,check=True)
    assert manifest.read_bytes() == original_bytes
    assert settings.read_bytes() == b"existing browser settings"
    assert previous.is_file()
    print("Migrated the existing Chrome origin and host, ran a framed status request, rejected a different origin, and restored the exact original manifest without altering settings.")
