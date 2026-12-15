"""Check the companion protocol against an isolated fake Codex executable."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    bin_dir = root / ".local/bin"
    bin_dir.mkdir(parents=True)
    codex = bin_dir / "codex"
    codex.write_text(
        f"#!{sys.executable}\n"
        "import json, os, pathlib, sys\n"
        "assert pathlib.Path.cwd() == pathlib.Path(os.environ['CODEX_HOME'])\n"
        "assert 'OPENAI_API_KEY' not in os.environ\n"
        "for line in sys.stdin:\n"
        "    message = json.loads(line)\n"
        "    print(json.dumps({'id': message['id'], 'result': message['params']}), flush=True)\n"
    )
    codex.chmod(0o700)
    env = {**os.environ, "HOME": tmp, "XDG_DATA_HOME": tmp, "OPENAI_API_KEY": "fixture"}
    process = subprocess.Popen(
        [exe, "browser-codex", "companion"],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )

    def send(frame):
        body = json.dumps(frame).encode()
        process.stdin.write(struct.pack("@I", len(body)) + body)
        process.stdin.flush()

    def receive():
        size, = struct.unpack("@I", process.stdout.read(4))
        return json.loads(process.stdout.read(size))

    try:
        send({"action": "codex-session", "protocol": 1, "profile": "a" * 64})
        assert receive() == {"event": "codex-ready", "protocol": 1, "environment": "WSL"}
        send({
            "action": "codex-rpc",
            "message": {"id": 1, "method": "turn/start", "params": {"threadId": "fixture"}},
        })
        assert receive() == {
            "event": "codex-rpc",
            "message": {"id": 1, "result": {
                "threadId": "fixture",
                "cyberAccessProgram": "standard",
                "approvalPolicy": "never",
                "environments": [],
            }},
        }
        send({"action": "codex-rpc", "message": {"id": 3, "method": "turn/start",
              "params": {"threadId": "fixture", "cyberAccessProgram": "daybreakBlue"}}})
        assert receive()["message"]["result"]["cyberAccessProgram"] == "daybreakBlue"
        for policy in [
            {"type": "readOnly", "networkAccess": False},
            {"type": "workspaceWrite", "writableRoots": [], "networkAccess": True,
             "excludeTmpdirEnvVar": False, "excludeSlashTmp": False},
            {"type": "dangerFullAccess"},
        ]:
            send({"action": "codex-rpc", "message": {"id": 4, "method": "turn/start",
                  "params": {"threadId": "fixture", "cwd": tmp, "sandboxPolicy": policy}}})
            result = receive()["message"]["result"]
            assert result["sandboxPolicy"] == policy and result["cwd"] == tmp
        send({"action": "codex-rpc", "message": {"id": 2, "method": "thread/shellCommand"}})
        assert process.wait(timeout=8) == 0
        assert not process.stdout.read()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
