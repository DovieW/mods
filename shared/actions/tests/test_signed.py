import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from action_bundle import verify, load, Invalid


class Bundles(unittest.TestCase):
    def test_signed_example(self):
        fixture = load((ROOT / "tests/signed.json").read_bytes())
        raw = json.dumps(fixture["bundle"])
        self.assertEqual(verify(raw, "android", fixture["publisher"])["revision"], 9)
        for params in [("browser",), ("android", "other"), ("android", None, 9)]:
            with self.assertRaises(Invalid):
                verify(raw, *params)
        with self.assertRaises(Invalid):
            verify(json.dumps(dict(fixture["bundle"], payload="e30=")), "android")
        with self.assertRaises(Invalid):
            load('{"name":"a", "name":"b"}')
