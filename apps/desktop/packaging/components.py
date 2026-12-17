"""Export tested native build inputs without deployment bindings or install metadata."""
import hashlib
import json
from pathlib import Path
import sys

from build import archive


def export(root, output):
    manifest = json.loads((root / "manifest.json").read_text())
    for name in ("ui/broker.py", "ui/routes.py", "ui/updater.py", "release.json"):
        del manifest[name]
        if name == "release.json":
            (root / name).rename(root / "build.json")
        else:
            (root / name).unlink()
    manifest["build.json"] = hashlib.sha256((root / "build.json").read_bytes()).hexdigest()
    (root / "manifest.json").write_text(json.dumps(manifest, sort_keys=True))
    archive(root, output)


if __name__ == "__main__":
    export(Path(sys.argv[1]), Path(sys.argv[2]))
