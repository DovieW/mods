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

    def test_monitor_arrival(self):
        outputs = fixture()
        external = outputs["HDMI-1"]
        external.update(
            enabled=False,
            primary=True,
            mirror=True,
            mode="3840x2160@60",
            size={"width": 3840, "height": 2160},
        )
        full = {"width": 1920, "height": 1080}
        external["modes"] = {
            "3840x2160@60": external["size"],
            "1920x1080@120": full,
            "1920x1080@60": full,
        }
        target = display.arrival_layout(outputs)
        self.assertEqual(display.position(target), "Above")
        self.assertEqual(target["HDMI-1"]["mode"], "1920x1080@60")
        self.assertTrue(target["eDP-1"]["primary"])
        self.assertFalse(target["HDMI-1"]["primary"])
        self.assertEqual(target["eDP-1"]["pos"], [0, 1080])
        self.assertEqual(target["eDP-1"]["scale"], 1.75)
        self.assertFalse(external["enabled"])
        external["modes"] = {"3840x2160@60": external["size"]}
        fallback = display.arrival_layout(outputs)
        self.assertEqual(fallback["HDMI-1"]["mode"], "3840x2160@60")
        self.assertEqual(fallback["eDP-1"]["pos"], [0, 2160])

    def test_arrival_only_on_new_connection(self):
        from unittest.mock import Mock

        monitor = Mock()
        monitor.poll.side_effect = [None] * 5 + [StopIteration]
        with (
            patch.dict(sys.modules, {"pyudev": Mock()}),
            patch.object(
                sys.modules["pyudev"].Monitor, "from_netlink", return_value=monitor
            ),
            patch.object(
                display,
                "connected_monitors",
                side_effect=[
                    set(),
                    {"HDMI"},
                    {"HDMI"},
                    {"HDMI", "DP"},
                    set(),
                    {"HDMI"},
                ],
            ),
            patch.object(display, "configure_arrival") as configure,
            self.assertRaises(StopIteration),
        ):
            display.watch_monitors()
        self.assertEqual(configure.call_count, 2)
        configure.assert_called_with("HDMI")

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

    def test_presets_keep_rate_and_adjust_neighbour(self):
        outputs = fixture()
        panel = outputs["eDP-1"]
        small = dict(width=1920, height=1200)
        panel["modes"] = {
            "1920x1200@60": small,
            "1920x1200@120": small,
            panel["mode"]: panel["size"],
        }
        self.assertEqual(display.resolutions(panel), [panel["mode"], "1920x1200@120"])
        preset = display.Preset("eDP-1", "laptop", "1920x1200@120")
        result = display.preset_layout(outputs, preset)
        self.assertEqual(result["HDMI-1"]["pos"], [1097, 0])
        self.assertEqual(outputs, fixture() | {"eDP-1": panel})
        with (
            patch.object(display, "screens", side_effect=[outputs, result]),
            patch.object(display, "run") as run,
        ):
            display.apply(result)
            self.assertIn("output.eDP-1.mode.1920x1200@120", run.call_args.args)
            self.assertFalse(any(".scale." in arg for arg in run.call_args.args))
            self.assertNotIn("output.HDMI-1.mode", " ".join(run.call_args.args))

    def test_presets_reject_stale_choices(self):
        outputs = fixture()
        outputs["HDMI-1"]["modes"] = {}
        for identity in ["monitor", "other"]:
            with self.assertRaises(ValueError):
                display.preset_layout(
                    outputs, display.Preset("HDMI-1", identity, "800x600@60")
                )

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
        menu.submit = lambda task, done, error: done(
            {
                "fronts": {"HDMI-1": {"pinned": False}},
                "selected": {"pinned": True},
                "app": "org.remmina.Remmina",
            }
        )
        widget = QWidget()
        menu.displays(QVBoxLayout(widget), fixture())
        widget.show()
        app.processEvents()
        labels = [b.text() for b in widget.findChildren(QPushButton)]
        widget.close()
        self.assertTrue(
            {
                "Above",
                "Resolution",
                "Move window",
                "Mirror",
            }
            <= set(labels)
        )


class MenuNavigation(unittest.TestCase):
    def test_next_work_size(self):
        import os

        try:
            import instant_menu as menu
        except ImportError as error:
            raise unittest.SkipTest(str(error)) from error
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(os.environ, {"XDG_RUNTIME_DIR": directory}),
        ):
            for value in ("4k", "native", "1080p", "16x10"):
                menu.set_next_size(value)
                self.assertEqual(menu.next_size_path().read_text().strip(), value)
            with self.assertRaises(ValueError):
                menu.set_next_size("invalid")
            menu.set_next_size("")
            self.assertFalse(menu.next_size_path().exists())

    def test_menu_focus_and_pin(self):
        import os
        import runpy

        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
        try:
            from PyQt6.QtCore import Qt
            from PyQt6.QtTest import QTest
            from PyQt6.QtWidgets import QApplication, QDialog
            import instant_menu
        except ImportError as error:
            raise unittest.SkipTest(str(error)) from error

        app = QApplication.instance() or QApplication([])
        script = Path(instant_menu.__file__).with_name("instant-wifi-connect")
        window = runpy.run_path(str(script))["Window"]
        with (
            patch.object(window, "load_bluetooth"),
            patch.object(instant_menu.Menu, "submit") as submit,
        ):
            w = window()
            w.show()
            app.processEvents()
            pin = w.menu.pin
            self.assertFalse(pin.isChecked())
            for control in (pin, w.menu.refresh_button):
                self.assertFalse(control.text())
                self.assertTrue(control.accessibleName())
                self.assertFalse(control.icon().isNull())
            inactive = Qt.ApplicationState.ApplicationInactive
            with patch.object(QApplication, "applicationState", return_value=inactive):
                pin.click()
                submit.call_args.args[1]({})
                w.focus_changed(inactive)
                self.assertFalse(w.dismiss.isActive())
                with (
                    patch.object(w.auto_close, "isChecked", return_value=True),
                    patch.object(w.menu, "reload"),
                ):
                    connected = w.show_connection_result.__globals__["Connected"]
                    w.show_connection_result(connected("Connected"))
                    self.assertTrue(w.isVisible())
                pin.click()
                submit.call_args.args[1]({})
                w.focus_changed(inactive)
                self.assertTrue(w.dismiss.isActive())
                w.focus_changed(Qt.ApplicationState.ApplicationActive)
                self.assertFalse(w.dismiss.isActive())
                dialog = QDialog(w)
                dialog.open()
                app.processEvents()
                w.dismiss_if_inactive()
                self.assertTrue(w.isVisible())
                dialog.reject()
                app.processEvents()
                w.menu.busy = True
                w.dismiss_if_inactive()
                self.assertTrue(w.isVisible())
                w.menu.busy = False
                w.focus_changed(inactive)
                QTest.qWait(220)
                self.assertFalse(w.isVisible())

    def test_warm_reopen_resets_the_visit(self):
        import os
        import runpy

        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
        try:
            from PyQt6.QtWidgets import QApplication
            import instant_menu
        except ImportError as error:
            raise unittest.SkipTest(str(error)) from error

        app = QApplication.instance() or QApplication([])
        script = Path(instant_menu.__file__).with_name("instant-wifi-connect")
        window = runpy.run_path(str(script))["Window"]
        with (
            patch.object(window, "load_bluetooth") as devices,
            patch.object(instant_menu.Menu, "submit") as submit,
        ):
            w = window()
            w.open_menu(first=True)
            app.processEvents()
            first_ready = submit.call_args.args[1]
            w.menu.pin.click()
            w.menu.open("Displays")
            w.close()
            self.assertFalse(w.menu.pin.isChecked())
            submit.reset_mock()
            w.toggle_menu()
            app.processEvents()
            self.assertTrue(w.isVisible())
            self.assertIsNone(w.menu.page)
            self.assertEqual(devices.call_count, 2)
            self.assertEqual(submit.call_args_list[0].args[0], w.read_wifi)
            first_ready({"active": {"id": "old"}})
            self.assertIsNone(w.menu.active)
            submit.call_args.args[1]({"active": {"id": "new"}})
            self.assertEqual(w.menu.active, "new")
            w.close()

    def test_fixed_connections_and_back(self):
        import os
        import runpy
        from unittest.mock import Mock

        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
        try:
            from PyQt6.QtCore import Qt
            from PyQt6.QtTest import QTest
            from PyQt6.QtWidgets import QApplication
            import instant_menu

            script = Path(instant_menu.__file__).with_name("instant-wifi-connect")
            window = runpy.run_path(str(script))["Window"]
        except ImportError as error:
            raise unittest.SkipTest(str(error)) from error
        app = QApplication.instance() or QApplication([])
        pins = [("bluetooth", "Headphones"), ("wifi", "Home")]
        with (
            patch.object(instant_menu, "shortcuts", return_value=pins),
            patch.object(window, "load_bluetooth"),
            patch.object(instant_menu.Menu, "submit") as submit,
        ):
            w = window()
            w.show()
            app.processEvents()
            self.assertEqual(submit.call_count, 1)
            w.start_connection = Mock()
            w.set_wifi(([("Home", "wifi-id")], ["wifi-id"]))
            w.set_devices(([("Headphones", "bt-id", False)], ""))
            menu = w.menu
            self.assertEqual(list(menu.pins), pins)
            for key in pins:
                menu.pins[key].click()
            self.assertEqual(
                [c.args[2] for c in w.start_connection.call_args_list],
                ["bt-id", "wifi-id"],
            )
            self.assertTrue(menu.pins[pins[1]].property("selected"))
            w.set_wifi(([("Home", "one"), ("Home", "two")], []))
            w.set_devices(([], ""))
            self.assertFalse(any(b.isEnabled() for b in menu.pins.values()))
            for name, link in menu.links.items():
                link.click()
                self.assertEqual(menu.page, name)
                QTest.keyClick(w, Qt.Key.Key_Escape)
                self.assertTrue(w.isVisible())
                self.assertIsNone(menu.page)
            QTest.keyClick(w, Qt.Key.Key_Escape)
            self.assertFalse(w.isVisible())
