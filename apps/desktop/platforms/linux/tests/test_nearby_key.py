import sys
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import nearby_key as key


class NearbyKeyTests(unittest.TestCase):
    def setUp(self):
        self.lease = key.Lease("computer.example.ts.net")
        for name, result in (
            ("installed", True),
            ("offer_setup", False),
            ("connect", Mock()),
            ("keys", []),
            ("unlocked", True),
            ("stop", None),
        ):
            mock = self.enterContext(patch.object(key, name, return_value=result))
            setattr(self, name, mock)
        self.connect.return_value.poll.return_value = None

    def test_setup_requires_new_observation(self):
        self.installed.return_value = False
        self.offer_setup.return_value = True
        self.lease.update([1], 0)
        self.connect.assert_not_called()
        self.installed.return_value = True
        self.lease.update([], 2)
        self.connect.assert_not_called()
        self.lease.update([1], 3)
        self.connect.assert_called_once()

    def test_decline_survives_focus_changes(self):
        self.installed.return_value = False
        for prompt in ([1], [], [1], [1]):
            self.lease.update(prompt, 1)
        self.offer_setup.assert_called_once()
        self.lease.update([2], 2)
        self.assertEqual(self.offer_setup.call_count, 2)
        self.connect.assert_not_called()

    def test_setup_skips_locked_or_local(self):
        self.installed.return_value = False
        self.unlocked.return_value = False
        self.lease.update([1], 0)
        self.unlocked.return_value = True
        self.keys.return_value = ["local"]
        self.lease.update([2], 1)
        self.offer_setup.assert_not_called()

    def test_single_lease_and_timeout(self):
        for t in (0, 5, 45, 90):
            self.lease.update([1], t)
        self.connect.assert_called_once()
        self.stop.assert_called_once()
        self.lease.update([], 91)
        self.lease.update([2], 92)
        self.assertEqual(self.connect.call_count, 2)

    def test_loss_of_focus_or_lock(self):
        self.lease.update([1], 0)
        self.lease.update([], 1)
        self.stop.assert_called_once()
        self.lease.update([2], 2)
        self.unlocked.return_value = False
        self.lease.update([2], 3)
        self.assertEqual(self.stop.call_count, 2)
        self.lease.update([3], 4)
        self.assertEqual(self.connect.call_count, 2)

    def test_local_or_ambiguous(self):
        self.lease.update([1, 2], 0)
        self.keys.return_value = ["hidraw1"]
        self.lease.update([1], 1)
        self.connect.assert_not_called()

    def test_failure_no_retry(self):
        self.connect.return_value.poll.return_value = 3
        for t in range(5):
            self.lease.update([1], t)
        self.connect.assert_called_once()

    def test_native_prompt_only(self):
        app, frame, dialog, text = [Mock() for _ in range(4)]
        app.get_name.return_value = "Google Chrome"
        frame.get_role_name.return_value = "frame"
        dialog.get_role_name.return_value = "dialog"
        text.get_role_name.return_value = "static"
        text.get_name.return_value = key.INSERT
        for parent, child in [(app, frame), (frame, dialog), (dialog, text)]:
            parent.__iter__ = lambda self, child=child: iter([child])
        api = Mock()
        api.get_desktop.return_value = [app]
        with patch.object(key.os, "readlink", return_value="/opt/google/chrome/chrome"):

            def check():
                return list(key.prompts(api, ["example.org"], None))

            dialog.get_name.return_value = key.TITLE + "example.org.evil"
            self.assertFalse(check())
            dialog.get_name.return_value = key.TITLE + "example.org"
            self.assertTrue(check())
            text.get_name.return_value = "Try again"
            self.assertFalse(check())
            text.get_name.return_value = key.INSERT
            dialog.get_role_name.return_value = "document web"
            self.assertFalse(check())


class SetupDialogTests(unittest.TestCase):
    def setUp(self):
        self.run = self.enterContext(patch.object(key.subprocess, "run"))
        self.enterContext(patch.object(key.os, "access", return_value=True))
        self.enterContext(patch.object(key, "unlocked", return_value=True))
        self.enterContext(patch.object(key, "keys", return_value=[]))

    def test_unavailable_source_or_decline_never_elevates(self):
        for codes in ([1], [0, 1]):
            self.run.reset_mock()
            self.run.side_effect = [Mock(returncode=c) for c in codes]
            self.assertFalse(key.offer_setup("host"))
            self.assertEqual(self.run.call_count, len(codes))

    def test_approval_invokes_only_local_installer(self):
        self.run.return_value.returncode = 0
        self.assertTrue(key.offer_setup("host"))
        self.assertEqual(
            self.run.call_args.args[0],
            [
                "/usr/bin/pkexec",
                "--disable-internal-agent",
                str(Path.home() / ".local/libexec/mods-install-nearby-key"),
            ],
        )
