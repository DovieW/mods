import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import agent_profiles as ap


class Profiles(unittest.TestCase):
    def test_bundled_overrides(self):
        local = {
            "inherits": "personal",
            "base": ["custom"],
            "profiles": {
                "custom": {"settings": {"reasoning": "low"}},
                "host/test": {"settings": {"reasoning": "high"}},
            },
        }
        data = ap.compose(local)
        self.assertTrue(data["shortcutGuide"])
        values, trace = ap.resolve(data, "test", "codex")
        self.assertEqual(trace["settings.reasoning"], ["common", "custom", "host/test"])
        self.assertEqual(values["settings"]["reasoning"], "high")
        self.assertNotIn("model", values["settings"])
        self.assertNotIn("common", local["profiles"])
        self.assertNotIn("shortcutGuide", local)
        with self.assertRaises(ValueError):
            ap.compose({**local, "profiles": {"common": {}}})
        with self.assertRaises(ValueError):
            ap.compose({**local, "inherits": "other"})

    def test_adopt_keeps_override_small(self):
        with (
            TemporaryDirectory() as tmp,
            patch.object(Path, "home", return_value=Path(tmp)),
            patch.dict(os.environ, {}, clear=True),
            patch("builtins.print"),
        ):
            path = Path(tmp) / "agents.json"
            local = {
                "inherits": "personal",
                "base": ["custom"],
                "profiles": {"custom": {}},
            }
            path.write_text(json.dumps(local))
            _, changes = ap.inspect(ap.load(path), "local", Path(tmp))
            ap.save(changes, Path(tmp) / "setup")
            ap.main(
                [
                    "status",
                    "--file",
                    str(path),
                    "--reviewed",
                    "--adopt",
                    "custom",
                    "codex",
                    "approval_policy",
                ]
            )
            local["profiles"]["custom"] = {"codex": {"approval_policy": "never"}}
            self.assertEqual(json.loads(path.read_text()), local)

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

    @patch.dict(os.environ, {}, clear=True)
    def test_ui_mapping(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            data = {
                "base": ["ui"],
                "profiles": {
                    "ui": {
                        "settings": {"theme": "github", "show_reasoning": True},
                        "codex": {"tui/status_line": ["task-progress"]},
                    }
                },
            }
            _, changes = ap.inspect(data, "h", home)
            ap.save(changes, home / "history")
            report, changes = ap.inspect(data, "h", home)
            self.assertEqual(changes, [])
            self.assertTrue(report["copilot"]["settings"]["main"]["showReasoning"])
            self.assertEqual(
                report["opencode"]["settings"]["cli"],
                {"theme": {"name": "github"}, "session": {"thinking": "show"}},
            )
            self.assertEqual(ap.safe("sk-example"), "[private]")
            data["profiles"]["ui"]["codex"]["typo.option"] = True
            with self.assertRaises(ValueError):
                ap.inspect(data, "h", home)

    @patch.dict(os.environ, {}, clear=True)
    def test_personal_sources(self):
        manifest = ap.load(
            Path(__file__).resolve().parents[1] / "scripts/personal.json"
        )
        for host in ("kubuntu-desktop", "kubuntu-laptop", "wsl-personal"):
            with self.subTest(host=host), TemporaryDirectory() as tmp:
                home = Path(tmp)
                _, changes = ap.inspect(manifest, host, home)
                ap.save(changes, home / "history")
                report, delta = ap.inspect(manifest, host, home)
                self.assertFalse(delta)
                self.assertEqual(
                    report["codex"]["settings"]["main"]["approval_policy"], "never"
                )
                self.assertEqual(
                    report["opencode"]["settings"]["cli"]["session"]["permissions"],
                    "autoaccept",
                )
                self.assertEqual(
                    report["copilot"]["settings"]["main"]["defaultPermissionMode"],
                    "allow-all",
                )
                self.assertIn(
                    "host/" + host, report["codex"]["sources"]["instructions.host"]
                )

    def test_limits_filter_and_retry(self):
        from types import SimpleNamespace

        sample = '{"data":[{"providerID":"other"},{"id":"example","providerID":"github-copilot","settings":{"secret":"private"},"limit":{"context":400000,"other":3}}]}'
        with (
            patch("time.sleep"),
            patch(
                "subprocess.run",
                side_effect=[
                    SimpleNamespace(stdout='{"data":[]}'),
                    SimpleNamespace(stdout=sample),
                ],
            ),
        ):
            self.assertEqual(ap.copilot_limits(), {"example": {"context": 400000}})

    @patch.dict(os.environ, {}, clear=True)
    def test_shortcuts_preserve_native_keys(self):
        manifest = ap.load(
            Path(__file__).resolve().parents[1] / "scripts/personal.json"
        )
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = home / ".config/opencode/cli.json"
            path.parent.mkdir(parents=True)
            path.write_text('{"keybinds":{"app.exit":"ctrl+d"}}')
            _, changes = ap.inspect(manifest, "personal", home)
            ap.save(changes, home / "history")
            keys = ap.load(path)["keybinds"]
            self.assertEqual(keys["app.exit"], "ctrl+d")
            self.assertEqual(keys["prompt.queue"].split(",")[0], "tab")
            self.assertNotIn("ctrl+q", keys["prompt.queue"])
            self.assertIn("shift+up", keys["variant.cycle"])
            self.assertIn("shift+down", keys["variant.list"])
            for key, action in {
                "ctrl+a": "input.line.home",
                "ctrl+e": "input.line.end",
                "ctrl+p": "input.move.up",
                "ctrl+n": "input.move.down",
                "ctrl+b": "input.move.left",
                "ctrl+f": "input.move.right",
                "ctrl+w": "input.delete.word.backward",
                "ctrl+k": "input.delete.to.line.end",
                "shift+left": "session.queued_prompts",
                "tab": "prompt.queue",
            }.items():
                self.assertEqual(
                    [name for name, value in keys.items() if key in value.split(",")],
                    [action],
                )
            report, delta = ap.inspect(manifest, "personal", home)
            self.assertFalse(delta)
            mapping = report["codex"]["settings"]["main"]["tui"]["keymap"]
            self.assertEqual(mapping["composer"]["queue"], "tab")
            self.assertEqual(
                mapping["chat"]["increase_reasoning_effort"][0], "shift-up"
            )
            self.assertEqual(
                mapping["chat"]["decrease_reasoning_effort"][0], "shift-down"
            )
            self.assertIn("alt+s", keys["prompt.stash.pop"])
            self.assertTrue(manifest["shortcutGuide"]["History"]["opencode"])

    def test_context_budget_uses_catalog_headroom(self):
        from types import SimpleNamespace

        sample = '{"models":[{"slug":"example","context_window":272000,"max_context_window":872000,"effective_context_window_percent":95}]}'
        with patch("subprocess.run", return_value=SimpleNamespace(stdout=sample)):
            self.assertEqual(
                ap.codex_limits()["example"],
                dict(
                    default=272000,
                    override_max=872000,
                    usable_default=258400,
                    effective_percent=95,
                    auto_compact_default=244800,
                ),
            )

    @patch.dict(os.environ, {}, clear=True)
    def test_reconcile_leaves_local_models_alone(self):
        data = ap.load(Path(__file__).resolve().parents[1] / "scripts/personal.json")
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            for name, (files, _) in ap.locations(home).items():
                path = files[""]
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(
                    'model = "user-choice"\n'
                    if name == "codex"
                    else '{"model":"user-choice"}'
                )
            _, changes = ap.inspect(data, "wsl-personal", home)
            ap.save(changes, home / "history")
            report, delta = ap.inspect(data, "wsl-personal", home)
            self.assertFalse(delta)
            for row in report.values():
                self.assertEqual(row["settings"]["main"]["model"], "user-choice")
            self.assertEqual(
                report["copilot"]["settings"]["main"]["effortLevel"], "medium"
            )
            self.assertEqual(
                report["codex"]["settings"]["main"]["tui"]["keymap"]["global"][
                    "toggle_fast_mode"
                ],
                "alt-shift-f",
            )

    @patch.dict(os.environ, {}, clear=True)
    def test_local_context_windows_preserve_provider_details(self):
        data = ap.load(Path(__file__).resolve().parents[1] / "scripts/personal.json")
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            path = home / ".config/opencode/opencode.json"
            path.parent.mkdir(parents=True)
            path.write_text(
                '{"providers":{"github-copilot":{"models":{"gpt-6.2-sol":{"limit":{"output":128000}}}}}}'
            )
            _, changes = ap.inspect(data, "personal", home)
            ap.save(changes, home / "history")
            models = ap.load(path)["providers"]["github-copilot"]["models"]
            self.assertEqual(
                models["gpt-6.2-sol"]["limit"],
                {"output": 128000, "input": 240000, "context": 368000},
            )
            self.assertEqual(models["claude-haiku-5.5"]["limit"]["input"], 88000)
            self.assertEqual(models["gpt-5.6-luna"]["limit"]["input"], 176000)
            self.assertNotIn("model", ap.load(path))
            self.assertFalse(ap.inspect(data, "personal", home)[1])
            self.assertEqual(
                ap.load(home / ".copilot/settings.json")["contextTier"], "default"
            )
            row = {"default": 500000, "effective_percent": 95, "override_max": 872000}
            result = ap.codex_user_limits({"model": row}, home / ".codex/config.toml")[
                "model"
            ]
            self.assertEqual(result["configured"], 240000)
            self.assertEqual(result["usable_configured"], 228000)
            self.assertEqual(result["compact_configured"], 216000)
