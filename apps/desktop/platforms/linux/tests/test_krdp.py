#!/usr/bin/env python3
"""Exercise KRdp display preparation without touching the real desktop."""

import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]


class KrdpScaleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state = Path(directory.name) / "krdp-scale.json"
        self.module = runpy.run_path(str(ROOT / "scripts/krdp-scale"))
        self.outputs = {"HDMI-A-1": 1.45}
        self.connected = mock.Mock(return_value=False)
        self.clock = mock.Mock()
        self.clock.time.return_value = 1000
        self.set_scale = mock.Mock(side_effect=self.apply_scale)
        self.read_outputs = mock.Mock(side_effect=lambda: [
            {"name": name, "scale": scale} for name, scale in self.outputs.items()
        ])
        patcher = mock.patch.dict(self.module["main"].__globals__, {
            "STATE_FILE": self.state,
            "connected": self.connected,
            "enabled_outputs": self.read_outputs,
            "set_scale": self.set_scale,
            "time": self.clock,
            "log": mock.Mock(),
            "restore_nomachine_display": mock.Mock(),
        })
        patcher.start()
        self.addCleanup(patcher.stop)

    def apply_scale(self, name, scale):
        self.outputs[name] = scale

    def prepare(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.module["prepare"]()

    def test_prepare_saves_original_geometry_and_sets_connection_grace(self):
        self.prepare()
        self.assertEqual(self.outputs, {"HDMI-A-1": 2.35})
        self.assertEqual(json.loads(self.state.read_text()), {
            "outputs": {"HDMI-A-1": 1.45}, "prepared_until": 1060,
        })

    def test_prepare_never_changes_an_existing_connections_geometry(self):
        self.connected.return_value = True
        self.prepare()
        self.set_scale.assert_not_called()
        self.read_outputs.assert_not_called()
        self.assertFalse(self.state.exists())

    def test_second_preparation_cannot_replace_the_pending_one(self):
        self.prepare()
        saved = self.state.read_text()
        self.set_scale.reset_mock()
        with self.assertRaisesRegex(RuntimeError, "already being prepared"):
            self.prepare()
        self.set_scale.assert_not_called()
        self.assertEqual(self.state.read_text(), saved)

    def test_idle_watcher_preserves_pending_preparation_then_expires_it(self):
        self.prepare()
        self.module["restore_if_idle"]()
        self.assertEqual(self.outputs["HDMI-A-1"], 2.35)
        self.clock.time.return_value = 1061
        self.module["restore_if_idle"]()
        self.assertEqual(self.outputs["HDMI-A-1"], 1.45)
        self.assertFalse(self.state.exists())

    def test_expired_preparation_is_not_restored_during_a_connection(self):
        self.prepare()
        self.clock.time.return_value = 2000
        self.connected.return_value = True
        self.module["restore_if_idle"]()
        self.assertEqual(self.outputs["HDMI-A-1"], 2.35)
        self.assertTrue(self.state.exists())

    def test_client_exit_waits_for_the_last_server_socket_to_close(self):
        self.prepare()
        self.connected.return_value = True
        self.module["restore_if_idle"](release=True)
        self.assertEqual(self.outputs["HDMI-A-1"], 2.35)
        self.assertEqual(self.module["prepared_until"](), 0)
        self.connected.return_value = False
        self.module["restore_if_idle"]()
        self.assertEqual(self.outputs["HDMI-A-1"], 1.45)
        self.assertFalse(self.state.exists())

    def test_failed_client_restores_without_waiting_for_grace_to_expire(self):
        self.prepare()
        self.module["restore_if_idle"](release=True)
        self.assertEqual(self.outputs["HDMI-A-1"], 1.45)
        self.assertFalse(self.state.exists())

    def test_retry_does_not_overwrite_the_original_physical_scale(self):
        self.prepare()
        self.clock.time.return_value = 1061
        self.prepare()
        self.assertEqual(self.module["load_state"](), {"HDMI-A-1": 1.45})
        self.module["restore_if_idle"](release=True)
        self.assertEqual(self.outputs["HDMI-A-1"], 1.45)

    def test_unapplied_scale_fails_preparation_and_remains_recoverable(self):
        self.set_scale.side_effect = None
        with self.assertRaisesRegex(RuntimeError, "did not apply"):
            self.prepare()
        self.assertEqual(self.module["prepared_until"](), 0)
        self.set_scale.side_effect = self.apply_scale
        self.module["restore_if_idle"]()
        self.assertFalse(self.state.exists())

    def test_socket_inspection_failure_does_not_restore_a_live_display(self):
        self.prepare()
        self.clock.time.return_value = 2000
        self.connected.side_effect = RuntimeError("ss failed")
        with self.assertRaisesRegex(RuntimeError, "ss failed"):
            self.module["restore_if_idle"]()
        self.assertEqual(self.outputs["HDMI-A-1"], 2.35)
        self.assertTrue(self.state.exists())


class NoMachineHandoffTests(unittest.TestCase):
    def test_stale_display_is_restored_using_its_actual_session(self):
        module = runpy.run_path(str(ROOT / "scripts/krdp-scale"))
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "nomachine-display.json"
            state.write_text(json.dumps({
                "original": {"mode": "3840x2160@120"},
                "active_session": "last-session",
            }))
            with mock.patch.dict(module["restore_nomachine_display"].__globals__,
                                 {"STATE_DIR": Path(directory)}), \
                 mock.patch("subprocess.run", side_effect=[
                     subprocess.CompletedProcess([], 0, "", ""),
                     subprocess.CompletedProcess([], 0, "", ""),
                 ]) as run:
                module["restore_nomachine_display"]()
                self.assertEqual(run.call_args_list[1].args[0], [
                    "/usr/local/libexec/nomachine-display", "disconnect", "last-session",
                ])

    def test_live_nomachine_connection_cannot_have_its_display_changed(self):
        module = runpy.run_path(str(ROOT / "scripts/krdp-scale"))
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "nomachine-display.json").write_text(
                json.dumps({"original": {"mode": "3840x2160@120"}})
            )
            with mock.patch.dict(module["restore_nomachine_display"].__globals__,
                                 {"STATE_DIR": Path(directory)}), \
                 mock.patch("subprocess.run", return_value=
                            subprocess.CompletedProcess([], 0, "live socket", "")) as run:
                with self.assertRaisesRegex(RuntimeError, "close the NoMachine"):
                    module["restore_nomachine_display"]()
                self.assertEqual(run.call_count, 1)


class KrdpWatcherTests(unittest.TestCase):
    def run_watcher(self, connections):
        module = runpy.run_path(str(ROOT / "scripts/krdp-panel-watch"))
        namespace = module["main"].__globals__
        calls = mock.Mock()
        remaining = len(connections)

        def pause(_seconds):
            nonlocal remaining
            remaining -= 1
            if remaining == 0:
                namespace["running"] = False

        with mock.patch.dict(namespace, {
            "connected": mock.Mock(side_effect=connections),
            "panel": calls.panel,
            "scale": calls.scale,
            "reap_audio": mock.Mock(),
            "signal": mock.Mock(),
            "time": mock.Mock(sleep=mock.Mock(side_effect=pause)),
            "running": True,
        }):
            self.assertEqual(module["main"](), 0)
        return calls.mock_calls

    def test_connect_and_disconnect_never_activate_or_release_scale(self):
        self.assertEqual(self.run_watcher([False, True, True, False]), [
            mock.call.panel("deactivate"),
            mock.call.scale("restore-if-idle"),
            mock.call.panel("activate"),
            mock.call.panel("activate"),
            mock.call.panel("deactivate"),
            mock.call.scale("restore-if-idle"),
            mock.call.scale("restore-if-idle"),
        ])

    def test_stopping_watcher_only_requests_guarded_display_cleanup(self):
        self.assertEqual(self.run_watcher([True]), [
            mock.call.panel("activate"),
            mock.call.panel("deactivate"),
            mock.call.scale("restore-if-idle"),
        ])
