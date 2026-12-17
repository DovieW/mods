import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
try:
    import instant_display as display
    import instant_actions as actions
except ModuleNotFoundError as error:
    if error.name not in ("dbus", "gi"):
        raise
    raise unittest.SkipTest("Kubuntu session libraries required") from error


def fixture():
    laptop = dict(
        panel=True,
        identity="laptop",
        enabled=True,
        primary=True,
        mirror=False,
        pos=[0, 0],
        scale=1.75,
        mode="2880x1800@120",
        size=dict(width=2880, height=1800),
        rotation=1,
    )
    return {
        "eDP-1": laptop,
        "HDMI-1": dict(
            laptop,
            panel=False,
            identity="monitor",
            primary=False,
            pos=[1646, 0],
            scale=1,
            mode="1920x1080@60",
            size=dict(width=1920, height=1080),
        ),
    }


class InstantMenu(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for module in (display, actions):
            mock = patch.object(module, "STATE", Path(folder.name))
            mock.start()
            self.addCleanup(mock.stop)

    def test_layouts(self):
        for direction, offset in zip(display.DIRECTIONS, [1920, 1080, 1029, 1646]):
            result = display.layout(fixture(), direction)
            self.assertEqual(display.position(result), direction)
            self.assertEqual(sum(sum(x["pos"]) for x in result.values()), offset)
        for mode in ("Mirror", "Laptop only", "External only"):
            layout = display.layout(fixture(), mode)
            self.assertEqual(display.position(layout), mode)
            self.assertEqual(layout["eDP-1"]["mode"], "2880x1800@120")
            self.assertEqual(sum(x["primary"] for x in layout.values()), 1)

    def test_native_mirror(self):
        mirrored = display.layout(fixture(), "Mirror")
        with (
            patch.object(display, "screens", side_effect=[fixture(), mirrored]),
            patch.object(display, "run") as run,
        ):
            display.apply(mirrored)
            self.assertIn("output.HDMI-1.mirror.eDP-1", run.call_args.args)
            self.assertFalse(any(".mode." in a for a in run.call_args.args))

    def test_remember_and_cancel(self):
        other = display.layout(fixture(), "Above")
        display.save("pending-test", fixture())
        display.keep("test", other)
        self.assertEqual(display.layout(fixture(), "Extend"), other)
        with patch.object(display, "apply") as apply:
            display.rollback("test")
            apply.assert_not_called()
            display.save("pending-revert", fixture())
            display.rollback("revert")
            apply.assert_called_once_with(fixture())

    def test_unplug(self):
        with (
            patch.object(
                display, "screens", return_value={"eDP-1": fixture()["eDP-1"]}
            ),
            patch.object(display, "run") as run,
        ):
            display.apply(display.layout(fixture(), "External only"))
            self.assertIn("output.eDP-1.enable", run.call_args.args)
            self.assertNotIn("HDMI", str(run.call_args))

    def test_preserve_user_changes(self):
        after = display.layout(fixture(), "Above")
        with (
            patch.object(actions, "inhibit"),
            patch.object(
                actions, "copyq", return_value="Presentation mode is on."
            ) as copyq,
            patch.object(actions, "request", return_value={"front": None}),
            patch.object(
                actions, "screens", return_value=display.layout(fixture(), "Left")
            ),
            patch.object(actions, "apply") as apply,
        ):
            actions.begin(fixture(), after)
            actions.end()
            apply.assert_not_called()
            copyq.assert_called_once_with("status")
            self.assertIsNone(display.read("presentation"))


class DisplayControls(unittest.TestCase):
    def test_extended_controls_offscreen(self):
        import os

        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
        try:
            from PyQt6.QtWidgets import QApplication, QPushButton, QVBoxLayout, QWidget
            from instant_menu import Menu
        except ImportError as error:
            raise unittest.SkipTest(str(error)) from error
        app = QApplication.instance() or QApplication([])
        menu = Menu.__new__(Menu)
        menu.active = "test"
        menu.generation = 1
        menu.submit = lambda task, done, error: done({"front": {"pinned": False}})
        widget = QWidget()
        menu.displays(QVBoxLayout(widget), fixture())
        widget.show()
        app.processEvents()
        labels = [b.text() for b in widget.findChildren(QPushButton)]
        widget.close()
        self.assertTrue({"Above", "Pin window", "Move window", "Mirror"} <= set(labels))
