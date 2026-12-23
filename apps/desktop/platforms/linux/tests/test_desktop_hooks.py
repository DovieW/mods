from pathlib import Path
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[1]


class IntegrationTests(unittest.TestCase):
    def test_nomachine_and_panel(self):
        display = (ROOT / "scripts/nomachine-display").read_text()
        remote_panel = (ROOT / "scripts/remote-panel").read_text()
        client = (ROOT / "scripts/nomachine-client").read_text()
        microphone = (ROOT / "scripts/nomachine-microphone-guard").read_text()
        self.assertIn("REMOTE_WIDTH = 1920", display)
        self.assertIn("REMOTE_HEIGHT = 1200", display)
        self.assertIn("REMOTE_SCALE = 1.15", display)
        self.assertIn("display driver did not apply", display)
        self.assertIn("/usr/local/libexec/remote-panel", display)
        self.assertIn("org.kde.PlasmaShell.evaluateScript", remote_panel)
        self.assertIn('"hiding": "none"', remote_panel)
        self.assertIn("state[\"sessions\"]", remote_panel)
        self.assertIn('session.get("source") == source', remote_panel)
        self.assertIn("restored", display)
        self.assertIn("GAMESCOPE_SCALE = 1.5", client)
        self.assertIn('"kscreen-doctor", "--json"', client)
        self.assertIn('"-W"', client)
        self.assertIn("application.process.binary", microphone)
        self.assertIn("set-source-output-mute", microphone)
        self.assertIn("MICROPHONE_GUARD", client)
        self.assertIn("STATE_FILE.unlink(missing_ok=True)", display)
        self.assertNotIn("REMOTE_BRIGHTNESS", display)
        self.assertIn("Hooks must never prevent a remote login", display)

    def test_krdp(self):
        scale = (ROOT / "scripts/krdp-scale").read_text()
        panel_watch = (ROOT / "scripts/krdp-panel-watch").read_text()
        self.assertIn("sport", panel_watch)
        self.assertIn(":3389", panel_watch)
        self.assertIn("/usr/local/libexec/remote-panel", panel_watch)
        self.assertIn("krdp-scale", panel_watch)
        self.assertIn("krdp-audio", panel_watch)
        self.assertIn("reap_audio()", panel_watch)
        self.assertNotIn('scale("activate")', panel_watch)
        self.assertIn('scale("restore-if-idle")', panel_watch)
        self.assertIn('TARGET_SCALE = 2.35', scale)
        self.assertIn('["kscreen-doctor", f"output.{name}.scale.{scale:g}"]', scale)
        self.assertNotIn(".mode.", scale)
        self.assertIn('if current:\n            panel("activate")', panel_watch)
        self.assertNotIn("if current != active", panel_watch)

    def test_screenshot_actions(self):
        active_capture = (ROOT / "scripts/capture-active-window").read_text()
        flameshot_capture = (ROOT / "scripts/capture-flameshot").read_text()
        self.assertIn("flameshot gui --path", flameshot_capture)
        self.assertIn("flameshot full --path", flameshot_capture)
        self.assertIn("QT_QPA_PLATFORM=wayland", flameshot_capture)
        self.assertIn("wl-copy --foreground --type image/png", flameshot_capture)
        self.assertIn("spectacle \\", active_capture)
        self.assertIn("--activewindow", active_capture)
        self.assertIn("--output", active_capture)
        self.assertIn("wl-copy --foreground --type image/png", active_capture)

    def test_remote_panel_restores_recreated_plasma_panel_ids(self):
        module = runpy.run_path(str(ROOT / "scripts/remote-panel"))
        restored = module["restore_states"](
            [{"id": 149, "hiding": "none"}],
            [{"id": 74, "hiding": "autohide"}],
        )
        self.assertEqual(restored, [{"id": 149, "hiding": "autohide"}])

    def test_taskbar_login_toggle_and_remote_restore(self):
        from unittest.mock import patch
        module = runpy.run_path(str(ROOT / "scripts/remote-panel"))
        live = [{"id": 24, "hiding": "autohide"}]
        state = {"sessions": {}, "original": []}
        def apply(panels):
            live[:] = panels
        with patch.dict(module["taskbar"].__globals__, {
            "panel_states": lambda: list(live), "set_panels": apply,
            "load_state": lambda: state, "save_state": lambda _: None,
            "log": lambda _: None, "STATE_FILE": unittest.mock.Mock(),
        }):
            module["taskbar"]("show")
            module["deactivate"]("krdp", "absent")
            self.assertEqual(live[0]["hiding"], "none")
            module["activate"]("krdp", "test")
            module["taskbar"]("toggle")
            self.assertEqual(live[0]["hiding"], "none")
            module["deactivate"]("krdp", "test")
            self.assertEqual(live[0]["hiding"], "autohide")
            module["taskbar"]("toggle")
            self.assertEqual(live[0]["hiding"], "none")
            module["taskbar"]("autohide")
            self.assertEqual(live[0]["hiding"], "autohide")
