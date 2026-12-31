"""Small per-user state store. Read-only discovery never creates files or starts services."""
from __future__ import annotations
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
from contextlib import closing, contextmanager

from catalog import MODS, SYSTEM, ACTIONS

DATA = Path(os.environ.get("LOCALAPPDATA" if SYSTEM == "windows" else "XDG_DATA_HOME",
                           Path.home() / ".local/share")) / "desktop-mods"
SERVICES = {"ai-customization": "dot-ai-customization.timer", "remote-send": "desktop-mods.service"}


def private(path):
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or (os.name != "nt" and
            (info.st_uid != os.getuid() or info.st_mode & 0o077)):
        raise ValueError("The application data directory must be private.")
    return path


def service(*args):
    return subprocess.run(["systemctl", "--user", *args], timeout=12, capture_output=True).returncode == 0


class State:
    def __init__(self, root=None):
        self.root = root or DATA
        self.db = self.root / "preferences.sqlite"
        self.version = 1

    @contextmanager
    def transaction(self):
        private(self.root)
        if self.db.is_symlink():
            raise ValueError("Settings path is a link.")
        with closing(sqlite3.connect(self.db, timeout=3)) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version > self.version:
                raise ValueError("Newer settings version requires an updated Desktop Mods.")
            conn.execute("CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
            conn.execute("PRAGMA user_version=1")
            yield conn

    def get(self, key, default=None):
        if not self.db.exists():
            return default
        with closing(sqlite3.connect(f"{self.db.absolute().as_uri()}?mode=ro", uri=True)) as conn:
            row = conn.execute("SELECT value FROM preferences WHERE name=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def set(self, key, value):
        with self.transaction() as conn:
            conn.execute("INSERT OR REPLACE INTO preferences VALUES (?,?)", (key, json.dumps(value)))

    def move(self, key, item, remove=False):
        with self.transaction() as conn:
            row = conn.execute("SELECT value FROM preferences WHERE name=?", (key,)).fetchone()
            values = [i for i in (json.loads(row[0]) if row else []) if i != item]
            if not remove:
                values.insert(0, item)
            if key == "recent":
                values = values[:12]
            conn.execute("INSERT OR REPLACE INTO preferences VALUES (?,?)", (key, json.dumps(values)))

    def recent(self, action):
        if action in ACTIONS:
            self.move("recent", action)

    def enabled(self, name):
        return self.get("enabled." + name, True)

    def toggle(self, name, enable):
        if name not in MODS:
            raise ValueError("Unknown mod")
        if self.enabled(name) == enable:
            return False
        if name == "window-drag" and not enable:
            from window_drag import configure
            configure(self, None)
        if name == "link-routing" and not enable:
            from link_routing import restore
            restore(self)
        if name == "clipboard" and not enable and SYSTEM == "linux":
            from clipboard_backend import ROUTE, route
            if ROUTE.exists():
                route(False)
        unit = SERVICES.get(name) if SYSTEM == "linux" else None
        restore = "restore." + name
        if unit and not enable:
            active = service("is-active", "--quiet", unit)
            if active and not service("stop", unit):
                raise ValueError("Could not stop the active user service.")
            self.set(restore, active)
        flag = self.root / (name + ".disabled")
        if enable:
            flag.unlink(missing_ok=True)
        else:
            private(self.root)
            flag.touch(mode=0o600)
        self.set("enabled." + name, enable)
        if unit and enable and self.get(restore, False):
            if not service("start", unit):
                raise ValueError("Enabled. Could not resume the previously active user service.")
            self.set(restore, False)
        return True
