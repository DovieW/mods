import json
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
import instant_connect_handoff as client
import video_earphones as video

ADDRESS = "10:20:30:40:50:60"
CONFIG = {"host": "demo.example.ts.net", "port": 7335, "token": "test-only"}


class VideoTests(unittest.TestCase):
    def test_target_contract(self):
        with patch.object(client.http.client, "HTTPConnection") as conn:
            http = conn.return_value
            response = http.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps(
                {"state": "available", "address": ADDRESS}
            )
            self.assertEqual(
                client.request_android_mods(CONFIG, "video-target"), ADDRESS
            )
            self.assertEqual(
                http.request.call_args.args, ("POST", "/v1/bluetooth/video-target")
            )
            self.assertEqual(http.request.call_args.kwargs["body"], "{}")
            response.read.return_value = '{"state":"available","address":"anything"}'
            with self.assertRaises(ValueError):
                client.request_android_mods(CONFIG, "video-target")
            response.status = 409
            with self.assertRaises(ValueError):
                client.request_android_mods(CONFIG, "video-release", ADDRESS)
            self.assertEqual(
                http.request.call_args.args, ("POST", "/v1/bluetooth/video-release")
            )

    def test_streams(self):
        def stream(index, exe, **values):
            return {
                "index": index,
                "mute": False,
                "corked": False,
                "volume": {"left": {"value": 12}},
                "properties": {
                    "application.process.binary": exe,
                    "application.process.id": "42",
                },
                **values,
            }

        rows = [
            stream(1, "mpv"),
            stream(2, "chrome"),
            stream(3, "mpv", mute=True),
            stream(4, "mpv", corked=True),
            stream(5, "zoom"),
            stream(6, "chrome", volume={}),
        ]
        with patch.object(video, "pulse", return_value=json.dumps(rows)):
            self.assertEqual(video.streams(), {1: ("mpv", "42"), 2: ("youtube", "42")})


class TransferTests(unittest.TestCase):
    def setUp(self):
        self.stream = ("mpv", "42")
        self.target = {"name": "bluez_output.test", "index": 6}
        self.mocks = {}
        for key in [
            "streams",
            "paired",
            "focused",
            "connect",
            "output",
            "selected",
            "pulse",
            "request_android_mods",
        ]:
            mock = MagicMock()
            self.mocks[key] = mock
            p = patch.object(video, key, mock)
            p.start()
            self.addCleanup(p.stop)
        video.streams.return_value = {5: self.stream}
        video.paired.return_value = ("path", False)
        video.focused.return_value = True
        video.output.return_value = self.target
        video.selected.side_effect = [False, True]
        video.request_android_mods.side_effect = [ADDRESS, "disconnected", "connected"]

    def run_transfer(self):
        return video.transfer(CONFIG, 5, self.stream, lambda: True)

    def test_only_targeted_release_and_move(self):
        self.assertIn("playing", self.run_transfer())
        video.request_android_mods.assert_called_with(CONFIG, "video-release", ADDRESS)
        video.connect.assert_called_once_with("path")
        video.pulse.assert_called_once_with("move-sink-input", "5", "bluez_output.test")

    def test_no_phone_contact_when_background(self):
        video.focused.return_value = False
        self.run_transfer()
        video.request_android_mods.assert_not_called()

    def test_no_connected_phone_earphones_leaves_audio_alone(self):
        video.request_android_mods.side_effect = ValueError(
            "Android Mods returned HTTP 409"
        )
        with self.assertRaises(ValueError):
            self.run_transfer()
        video.request_android_mods.assert_called_once_with(CONFIG, "video-target")
        video.paired.assert_not_called()
        video.connect.assert_not_called()
        video.pulse.assert_not_called()

    def test_unpaired_is_not_released(self):
        video.paired.return_value = None
        self.assertIn("Pair", self.run_transfer())
        video.request_android_mods.assert_called_once_with(CONFIG, "video-target")
        video.connect.assert_not_called()

    def test_switch_or_pause_during_lookup(self):
        video.streams.side_effect = [{5: self.stream}, {}]
        self.run_transfer()
        video.request_android_mods.assert_called_once_with(CONFIG, "video-target")

    def test_no_second_release_on_multipoint(self):
        video.paired.return_value = ("path", True)
        self.run_transfer()
        video.request_android_mods.assert_called_once_with(CONFIG, "video-target")
        video.connect.assert_not_called()

    def test_phone_rejected_release(self):
        video.request_android_mods.side_effect = [ADDRESS, "not_paired"]
        self.run_transfer()
        video.connect.assert_not_called()

    def test_restore_after_failed_connect(self):
        video.connect.side_effect = RuntimeError()
        self.run_transfer()
        video.request_android_mods.assert_called_with(CONFIG, "connect", ADDRESS)
        video.pulse.assert_not_called()
