"""Exercise the native protocol with macOS ps fixtures on any Unix host."""
import json
from pathlib import Path
import struct
import subprocess
import tempfile

script = Path(__file__).with_name("chrome-memory").read_text()
with tempfile.TemporaryDirectory() as directory:
    fixture = Path(directory, "host")
    fixture.write_text(script.replace('ps -ww -U "$(id -un)" -o rss=,comm=', """printf '%s\\n' \\
' 200 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \\
' 25 /Applications/Google Chrome.app/Contents/Frameworks/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)' \\
' 80 /Applications/Other.app/Contents/MacOS/Google Chrome'"""))
    for action in ("resident-v1", "other"):
        body = json.dumps({"action": action}).encode()
        result = subprocess.run(
            ["/bin/sh", str(fixture)],
            input=struct.pack("<I", len(body)) + body,
            capture_output=True,
            timeout=3,
        )
        if action == "other":
            assert result.returncode and not result.stdout
        else:
            result.check_returncode()
            size, = struct.unpack("<I", result.stdout[:4])
            assert size == len(result.stdout) - 4
            assert json.loads(result.stdout[4:]) == {"resident": 225 * 1024}
