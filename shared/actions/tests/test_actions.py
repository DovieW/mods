import sys
from pathlib import Path
import json
import unittest
from threading import Event

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from mods_actions import Failed, Invalid, validate, run, preview

fixture = json.loads((ROOT / "tests/contract.json").read_bytes())
program = fixture["program"]


class Routines(unittest.TestCase):
    def test_examples(self):
        for path in (ROOT / "examples").glob("*.json"):
            example = json.loads(path.read_bytes())
            self.assertTrue(preview(validate([example], example["platform"]), example["id"]))

    def test_limits(self):
        for steps in fixture["reject"] + [[{"call":"volume","parameters":{"value":20}}] * 100]:
            with self.subTest(steps=steps), self.assertRaises(Invalid):
                validate([dict(program[0], steps=steps),program[1]], "android")
        with self.assertRaises(Invalid):
            validate(program * 2, "android")

    def test_run(self):
        for connected in (True,False):
            seen = []
            def invoke(spec, args, *_):
                seen.append((spec["id"],args))
                return {"connected":connected} if spec["id"] == "bluetooth.inspect" else {}
            report = run(program, "android", "listen", invoke)
            self.assertEqual(report["code"], "ok")
            self.assertNotIn("buds", str(report))
            self.assertEqual(seen[1], ("audio.set-volume",{"percent":42}) if connected else ("bluetooth.ensure-enabled",{}))

    def test_failures(self):
        e = Event()
        e.set()
        self.assertEqual(run(program,"android","listen",None,cancelled=e)["code"],"cancelled")
        def sample(**extra):
            return [dict(program[0], steps=[dict(program[0]["steps"][0], **extra)])]
        count = 0
        def invoke(*_):
            nonlocal count
            count += 1
            if count < 3:
                raise Failed("retryable")
            return {"connected": True}
        self.assertEqual(run(sample(onError="continue"), "android", "listen", invoke)["code"],"partial")
        self.assertEqual(run(sample(retries=1), "android", "listen", invoke)["code"],"ok")
        self.assertEqual(count,3)

    def test_recovery(self):
        def invoke(spec, *_):
            if spec["id"] == "bluetooth.inspect":
                raise Failed("no-device")
            return {}
        for key, code, steps in [("recover", "partial", ["no-device", "ok"]),
                                 ("unavailable", "missing-result", ["no-device"])]:
            data = [dict(program[0], steps=fixture[key])]
            report = run(data, "android", "listen", invoke)
            self.assertEqual(report["code"], code)
            self.assertEqual([s["code"] for s in report["steps"]], steps)
            self.assertEqual(run(data, "android", "listen", self.fail, context="remote")["code"], "not-allowed")
        report = run(program, "android", "listen", lambda *_: {"connected":1})
        self.assertEqual(report["code"], "invalid-result")
