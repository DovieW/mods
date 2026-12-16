import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import agent_profiles as ap


class Profiles(unittest.TestCase):
    def test_inherit(self):
        data = {
            "base": ["shared"],
            "profiles": {
                "shared": {"codex": {"x": 1, "a": ["one"]}},
                "host/h": {
                    "codex": {"x": 2, "a": {"$list": "append", "items": ["two"]}}
                },
                "h/codex": {"codex": {"x": None}},
            },
        }
        prefs, trace = ap.resolve(data, "h", "codex")
        self.assertEqual(prefs["codex"], {"x": None, "a": ["one", "two"]})
        self.assertEqual(trace["codex.x"], ["shared", "host/h", "h/codex"])
        data["profiles"]["shared"]["extends"] = ["shared"]
        with self.assertRaises(ValueError):
            ap.resolve(data, "h", "codex")

    @patch.dict(os.environ, {}, clear=True)
    def test_preview_apply_rollback(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            p = home / ".codex/config.toml"
            p.parent.mkdir()
            start = b'# keep me\nmodel = "old"\n[projects.a]\ntrust_level="trusted"\n'
            p.write_bytes(start)
            data = {
                "base": ["shared"],
                "profiles": {
                    "shared": {
                        "settings": {"model": "new"},
                        "instructions": {"workflow": "Guide"},
                        "copilot": {"theme": "auto"},
                    }
                },
            }
            report, changes = ap.inspect(data, "h", home)
            self.assertEqual(p.read_bytes(), start)
            ap.save(changes, home / "history")
            self.assertIn("# keep me", p.read_text())
            self.assertIn("trusted", p.read_text())
            self.assertFalse(ap.inspect(data, "h", home)[1])
            ap.rollback(home / "history")
            self.assertEqual(p.read_bytes(), start)
            with self.assertRaises(ValueError):
                ap.edit({}, "mcp/tokenSecret", "value")
