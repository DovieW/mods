"""Install the dedicated image shortcut. Keep existing KDE shortcut assignments."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "ui"))
from shortcuts import DEFAULT, IDENTITY, canonical, kde, set_shortcut
from state import State

name = "mods-image-actions"
state = State()
path = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "kwin/scripts" / name
wanted = state.get("shortcut", DEFAULT)
key, code = canonical(wanted)
owner = kde("action", str(code))
assigned = kde("shortcut", repr(IDENTITY))
if "--check" in sys.argv:
    print(json.dumps({"installed": path.is_dir(), "configured": str(code) in assigned,
                      "available": "[]" in owner or "'mods-image-actions'" in owner}))
    raise SystemExit(0)
if "[]" not in owner and "'mods-image-actions'" not in owner:
    raise SystemExit("Image Actions shortcut already assigned. Existing owner preserved.")
if assigned not in ("(@ai [],)", "([],)" ) and str(code) not in assigned:
    raise SystemExit("Existing Image Actions shortcut differs. Review it in KDE Settings.")
source = root / "platforms/linux/kwin" / name
path.parent.mkdir(parents=True, exist_ok=True)
if path.exists() and not path.is_symlink():
    raise SystemExit("Existing KWin script needs review.")
target = Path.home() / ".local/lib/desktop-mods/current/platforms/linux/kwin" / name
if source.resolve() != target.resolve():
    raise SystemExit("Select this release before registering the shortcut.")
if path.is_symlink() and path.readlink() != target:
    raise SystemExit("Unexpected KWin script owner.")
if not path.exists():
    path.symlink_to(target, target_is_directory=True)
subprocess.run(["kwriteconfig6", "--file", "kwinrc", "--group", "Plugins", "--key", name + "Enabled", "true"], check=True)
def command(*args):
    return subprocess.check_output(["qdbus6", "org.kde.KWin", "/Scripting", *args], text=True, timeout=5).strip()
if command("org.kde.kwin.Scripting.isScriptLoaded", name) != "true":
    command("org.kde.kwin.Scripting.loadScript", str(path / "contents/code/main.js"), name)
    command("org.kde.kwin.Scripting.start")
for attempt in range(20):
    try:
        result = set_shortcut(state, wanted)
        break
    except ValueError:
        if attempt >= 19:
            raise
        time.sleep(.1)
print(json.dumps(result))
