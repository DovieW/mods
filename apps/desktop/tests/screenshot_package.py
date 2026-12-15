"""Run the packaged compatibility engine against a synthetic loopback model."""
from __future__ import annotations
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

from PIL import Image

package = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(package / "ui"))
import providers
from state import State


class LocalModel(BaseHTTPRequestHandler):
    requests = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        assert self.headers.get("Authorization") is None
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request["model"] == "local-fixture"
        self.requests.append(request["model"])
        result = {"kind": "text", "content": "Example"}
        body = json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with tempfile.TemporaryDirectory() as d, HTTPServer(("127.0.0.1", 0), LocalModel) as server:
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        home = Path(d)
        source = home / "test document.png"
        Image.new("RGB", (10, 10), color="blue").save(source)
        env = {k: v for k, v in os.environ.items()
               if k in ("PATH", "SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR")}
        env.update(HOME=d, USERPROFILE=d, LOCALAPPDATA=d, APPDATA=d, XDG_STATE_HOME=d,
                   XDG_DATA_HOME=d, XDG_CONFIG_HOME=d, NO_PROXY="*", QT_QPA_PLATFORM="offscreen")
        prefs = State(home / "desktop-mods")
        base = f"http://127.0.0.1:{server.server_port}/v1"
        prefs.set("provider.custom", {"base": base, "model": "local-fixture"})
        prefs.set("ai.default.ocr", "custom")
        model = providers.compatible(base, "local-fixture")
        grant = "grant.screenshot-tools." + model["provider"]
        prefs.set(grant, True)
        suffix = ".exe" if os.name == "nt" else ""
        argv = ["extract", str(source), "--json"]
        run = subprocess.run([package / ("mods" + suffix), "_ocr", *argv], env=env,
                             stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
        assert run.returncode == 0, run.stderr
        assert json.loads(run.stdout)["content"] == "Example"
        prefs.set(grant, False)
        env["MODS_CUSTOM_MODEL"] = json.dumps(model)
        run = subprocess.run([package / ("screenshot-tools" + suffix), *argv, "--model", "custom"],
                             env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
        assert run.returncode != 0 and b"Allow Screenshot Tools" in run.stderr, run.stderr
        assert LocalModel.requests == ["local-fixture"]
        print("Packaged provider, compatibility command and in-flight grant recheck passed")
    finally:
        server.shutdown()
        thread.join()
