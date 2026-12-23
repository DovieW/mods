"""Kubuntu Instant Menu sections, hosted by the existing connection dialog."""

import json
import os
import tempfile
from functools import partial
from pathlib import Path
from time import monotonic

from PyQt6.QtGui import QIcon, QPixmap
from PyQt6.QtCore import QSize, Qt, QTimer, QThread, pyqtSignal, QProcess
from PyQt6.QtWidgets import (
    QApplication,
    QDialog,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QMenu,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSlider,
    QStackedWidget,
    QStyle,
    QVBoxLayout,
    QWidget,
)
import instant_actions as actions
import instant_display as display
import instant_windows as windows
from instant_display import run
import screenshot_target

SECTIONS = {
    "Connections": ("network-wireless", ()),
    "Displays": ("video-display", ("layout", "taskbar", "lights")),
    "Audio": ("audio-volume-high", ("audio",)),
    "Quick actions": ("system-run", ("base", "power", "tailscale")),
}


def shortcuts():
    # Optional fixed list supplied by the Linux package.
    try:
        entries = json.loads(
            (Path(__file__).resolve().parents[3] / "instant-pins.json").read_text()
        )
        if isinstance(entries, list):
            return [
                (kind, name)
                for kind, name in entries
                if kind in ("wifi", "bluetooth") and isinstance(name, str) and name
            ]
    except (OSError, ValueError, TypeError):
        pass
    return []


class Job(QThread):
    done = pyqtSignal(object)
    error = pyqtSignal(str)

    def __init__(self, task):
        super().__init__()
        self.task = task

    def run(self):
        try:
            self.done.emit(self.task())
        except Exception as exc:
            self.error.emit(str(exc)[:280])


def button(label, callback=None, checked=False):
    b = QPushButton(label.replace("&", "&&"))
    b.setMinimumHeight(34)
    b.setAutoDefault(False)
    if callback:
        b.clicked.connect(lambda: callback())
    if checked:
        b.setProperty("selected", True)
        b.setAccessibleDescription("Selected")
    return b


def symbol(name, color):
    path = {
        "audio-headphones": "M3 15v-3a9 9 0 0 1 18 0v3 M3 14h4v7H5q-2 0-2-2z M21 14h-4v7h2q2 0 2-2z",
        "network-wireless": "M2 8q10-9 20 0 M5 12q7-6 14 0 M8 16q4-3 8 0 M12 20v-.5",
        "video-display": "M3 4h18v13H3z M12 17v4 M8 21h8",
        "audio-volume-high": "M3 9h4l5-5v16l-5-5H3z M16 9q3 3 0 6 M19 6q6 6 0 12",
        "system-run": "M14 2 4 14h7l-1 8 10-12h-7z",
        "pin": "M8 3h8 M9 3v7l-4 4v1h14v-1l-4-4V3 M12 15v6",
        "refresh": "M20 10a8 8 0 1 0-1 7 M20 4v6h-6",
        "next": "M10 7l5 5-5 5",
    }[name]
    pixmap = QPixmap()
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24">'
        f'<path d="{path}" fill="none" stroke="{color}" stroke-width="1.8" '
        'stroke-linecap="round" stroke-linejoin="round"/></svg>'
    )
    pixmap.loadFromData(svg.encode(), "SVG")
    pixmap.setDevicePixelRatio(2)
    return pixmap


def section(box, title):
    label = QLabel(title)
    label.setProperty("heading", True)
    box.addWidget(label)


RDP_SIZES = {
    "": "Use saved work profile",
    "native": "Native display",
    "1080p": "Full HD  ·  1920 × 1080",
    "4k": "4K  ·  3840 × 2160",
    "16x10": "16:10  ·  2880 × 1800",
}


def next_size_path():
    return Path(os.environ["XDG_RUNTIME_DIR"]) / "reminenow-next-size"


def set_next_size(value):
    path = next_size_path()
    if not value:
        path.unlink(missing_ok=True)
        return
    if value not in RDP_SIZES:
        raise ValueError("Unknown RDP size")
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as stream:
        stream.write(value + "\n")
    Path(stream.name).replace(path)


def row(parent):
    box = QHBoxLayout()
    parent.addLayout(box)
    return box


def slider(box, name, value, callback):
    label = QLabel(name)
    label.setTextFormat(Qt.TextFormat.PlainText)
    box.addWidget(label)
    bar = QSlider(Qt.Orientation.Horizontal)
    bar.setAccessibleName(name)
    bar.setRange(0, 100)
    bar.setValue(value)
    box.addWidget(bar, 1)
    number = QLabel(f"{value}%")
    number.setMinimumWidth(46)
    box.addWidget(number)
    delay = QTimer(bar)
    delay.setSingleShot(True)
    delay.timeout.connect(lambda: callback(bar.value()))
    bar.valueChanged.connect(lambda v: (number.setText(f"{v}%"), delay.start(250)))


def popup(box, title, items, selected=False):
    b = button(title, checked=selected)
    menu = QMenu(b)
    for name, handler in items:
        action = menu.addAction(name.replace("&", "&&"))
        if handler:
            action.triggered.connect(lambda _, fn=handler: fn())
        else:
            action.setEnabled(False)
    b.setMenu(menu)
    box.addWidget(b)


def clear(layout):
    while layout.count():
        item = layout.takeAt(0)
        if item.widget():
            item.widget().deleteLater()
        elif item.layout():
            clear(item.layout())


class Menu:
    def __init__(self, owner, layout, connections):
        self.owner = owner
        self.jobs = set()
        self.busy = False
        self.generation = 0
        self.active = None
        self.labels = []
        self.page = None
        dark = owner.palette().window().color().lightness() < 128
        surface, border, hover, accent, muted, outline = (
            ("#243141", "#70849c", "#324866", "#96cbff", "#b8cada", "#526579")
            if dark
            else ("#ffffff", "#78899f", "#dfedff", "#124f98", "#455972", "#a0aec0")
        )
        self.owner.setStyleSheet(f"""
            QPushButton {{ padding: 5px 11px; border-radius: 8px;
                background: {surface}; color: palette(window-text); border: 1px solid {border}; }}
            QPushButton[tile="true"] {{ text-align: left; font-weight: bold; }}
            QPushButton:disabled {{ border-color: {outline}; color: {muted};
                background: palette(window); }}
            QPushButton:hover {{ background: {hover}; border-color: {accent}; }}
            QPushButton[selected="true"] {{ background: #1758a6; color: white;
                border-color: #66adff; }}
            QPushButton[selected="true"]:hover {{ background: #206bc2; }}
            QPushButton:pressed {{ background: #134787; color: white; }}
            QPushButton:focus {{ border: 2px solid {accent}; }}
            QPushButton[selected="true"]:focus {{ border: 2px solid white; }}
            QLabel[heading="true"] {{ font-weight: bold; color: {accent}; padding: 4px 0; }}
            QLabel#pageTitle {{ font-size: 18px; font-weight: bold; }}
            QPushButton[tool="true"] {{ padding: 0; }}
            QPushButton:checked {{ background: #1758a6; border-color: #66adff; }}
            QPushButton:checked:focus {{ border: 2px solid white; }}
            QPushButton[tool="true"]:focus {{ background: {hover}; }}
            QPushButton[tool="true"]:checked {{ background: #1758a6; }}
            QPushButton[tool="true"]:checked:focus {{ background: #206bc2; }}
            QPushButton[tool="true"]:focus, QPushButton[tool="true"]:hover,
            QPushButton[tool="true"]:checked, QPushButton[tool="true"]:checked:focus {{
                border: 1px solid {border};
            }}
            QGroupBox {{ border: 1px solid {outline}; border-radius: 9px; margin-top: 10px; }}
            QGroupBox::title {{ subcontrol-origin: margin; left: 12px; padding: 0 5px; }}
            QMenu::item {{ padding: 7px 24px; }}
        """)
        top = row(layout)
        self.back = button("Back", self.home)
        self.back.setIcon(
            owner.style().standardIcon(QStyle.StandardPixmap.SP_ArrowBack)
        )
        self.back.hide()
        top.addWidget(self.back)
        self.pins = {}
        entries = shortcuts()
        self.heading = QLabel("Quick connect" if entries else "Explore")
        self.heading.setObjectName("pageTitle")
        top.addWidget(self.heading, 1)

        def tool(name, label, callback=None):
            control = button("", callback)
            control.setProperty("tool", True)
            control.setAccessibleName(label)
            control.setToolTip(label)
            control.setFixedSize(38, 38)
            icon = QIcon(symbol(name, accent))
            icon.addPixmap(symbol(name, "white"), QIcon.Mode.Normal, QIcon.State.On)
            control.setIcon(icon)
            control.setIconSize(QSize(22, 22))
            top.addWidget(control)
            return control

        self.pin = tool("pin", "Keep menu above windows on all workspaces")
        self.pin.setCheckable(True)
        self.pin.toggled.connect(
            lambda on: self.pin.setToolTip(
                "Unpin menu" if on else self.pin.accessibleName()
            )
        )
        self.refresh_button = tool("refresh", "Refresh", self.reload)
        self.stack = QStackedWidget()
        layout.addWidget(self.stack, 1)
        self.pages = {}
        self.parts = {}
        for name in [None, *SECTIONS]:
            scroll = QScrollArea()
            scroll.setFrameShape(QFrame.Shape.NoFrame)
            scroll.setWidgetResizable(True)
            content = QWidget()
            inner = QVBoxLayout(content)
            inner.setContentsMargins(2, 2, 2, 2)
            inner.setSpacing(10)
            scroll.setWidget(content)
            self.stack.addWidget(scroll)
            self.pages[name] = scroll
            if name is None:
                home = inner
            elif name == "Connections":
                inner.addLayout(connections, 1)
                inner.addWidget(owner.auto_close)
            else:
                for key in SECTIONS[name][1]:
                    box = QVBoxLayout()
                    inner.addLayout(box)
                    self.parts[key] = box
                inner.addStretch()

        def grid():
            tiles = QGridLayout()
            tiles.setSpacing(10)
            for col in range(2):
                tiles.setColumnStretch(col, 1)
            home.addLayout(tiles)
            return tiles

        def tile(tiles, index, title, icon, callback):
            b = button(title, callback)
            b.setProperty("tile", True)
            b.setMinimumHeight(72)
            b.setAccessibleName(title)
            b.setText("")
            line = QHBoxLayout(b)
            line.setContentsMargins(16, 6, 16, 6)
            line.setSpacing(12)
            glyph = QLabel()
            line.addWidget(glyph)
            label = QLabel(title)
            label.setTextFormat(Qt.TextFormat.PlainText)
            font = label.font()
            font.setBold(True)
            label.setFont(font)
            line.addWidget(label, 1)
            b.arrow = QLabel()
            line.addWidget(b.arrow)
            b.glyph = glyph
            b.normal_image = symbol(icon, "#92caff" if dark else "#14549d")
            b.selected_image = symbol(icon, "white")
            glyph.setPixmap(b.normal_image)
            for child in b.findChildren(QLabel):
                child.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            tiles.addWidget(b, index // 2, index % 2)
            return b

        if entries:
            pins = grid()
            for i, (kind, name) in enumerate(entries):
                icon = "audio-headphones" if kind == "bluetooth" else "network-wireless"
                b = tile(pins, i, name, icon, partial(self.connect_pin, kind, name))
                b.setEnabled(False)
                self.pins[kind, name] = b
            home.addSpacing(6)
            label = QLabel("Explore")
            label.setProperty("heading", True)
            home.addWidget(label)
        categories = grid()
        self.links = {
            name: tile(categories, i, name, icon, partial(self.open, name))
            for i, (name, (icon, _)) in enumerate(SECTIONS.items())
        }
        for link in self.links.values():
            link.arrow.setPixmap(symbol("next", muted))
        home.addStretch()
        QApplication.instance().screenAdded.connect(self.screen_changed)
        QApplication.instance().screenRemoved.connect(self.screen_changed)

    def connect_pin(self, kind, name):
        self.pins[kind, name].target.click()

    def bind(self, kind, targets):
        for (source, name), pin in self.pins.items():
            if source != kind:
                continue
            matches = [b for label, b in targets if label == name]
            pin.target = matches[0] if len(matches) == 1 else None
            pin.setEnabled(pin.target is not None)
            pin.setToolTip("" if pin.target else "Check saved devices in Connections")
            selected = bool(pin.target and pin.target.property("selected"))
            pin.setProperty("selected", selected)
            kind_text = "Bluetooth" if source == "bluetooth" else "Wi-Fi"
            state = (
                "Connected"
                if selected
                else ("Connect" if pin.target else "Unavailable")
            )
            pin.glyph.setPixmap(pin.selected_image if selected else pin.normal_image)
            pin.arrow.setText("✓" if selected else "")
            for child in pin.findChildren(QLabel):
                child.setStyleSheet("color: white;" if selected else "")
            pin.setAccessibleDescription(f"{kind_text}  ·  {state}")
            pin.style().unpolish(pin)
            pin.style().polish(pin)

    def open(self, name):
        self.page = name
        self.heading.setText(name)
        self.back.show()
        self.stack.setCurrentWidget(self.pages[name])
        self.back.setFocus()
        self.refresh()

    def home(self):
        previous = self.page
        self.page = None
        self.generation += 1
        self.heading.setText("Quick connect" if self.pins else "Explore")
        self.stack.setCurrentWidget(self.pages[None])
        self.back.hide()
        self.links[previous].setFocus()

    def screen_changed(self, screen):
        QTimer.singleShot(500, self.refresh)

    def submit(self, task, done, error):
        job = Job(task)
        self.jobs.add(job)
        job.done.connect(done)
        job.error.connect(error)
        job.finished.connect(lambda: self.jobs.discard(job))
        job.start()

    def message(self, text):
        self.owner.status.setText(text)
        self.owner.feedback.setVisible(bool(text))

    def execute(self, task, callback=None):
        if self.busy:
            self.message("Wait for the current change to finish.")
            return
        self.busy = True
        self.message("Applying…")

        def finish(value=None, error=None):
            self.busy = False
            self.message(error or (value if isinstance(value, str) else ""))
            if not error and callback:
                callback(value)
            else:
                self.refresh()

        self.submit(task, finish, lambda e: finish(error=e))

    def command(self, *args):
        self.execute(lambda: run(*args))

    def reload(self):
        self.owner.load_bluetooth()
        self.submit(self.owner.read_wifi, self.owner.set_wifi, self.message)
        self.refresh()

    def refresh(self):
        self.generation += 1
        generation = self.generation

        def load(key, query, render):
            if not self.page or key not in SECTIONS[self.page][1]:
                return

            def show(value, error=False):
                if generation != self.generation:
                    return
                box = self.parts[key]
                clear(box)
                try:
                    if error:
                        raise ValueError(value)
                    render(box, value)
                except Exception as exc:
                    label = QLabel(str(exc)[:140])
                    label.setTextFormat(Qt.TextFormat.PlainText)
                    label.setWordWrap(True)
                    box.addWidget(label)

            self.submit(query, show, lambda e: show(e, True))

        load("layout", display.screens, self.displays)
        panel = str(Path(__file__).with_name("remote-panel"))
        load("taskbar", lambda: json.loads(run(panel, "mode")), self.taskbar)
        load("lights", display.lights, self.lights)
        load("audio", actions.audio, self.audio)
        load(
            "base",
            lambda: (
                actions.active("quiet"),
                actions.active("awake"),
                bool(display.read("presentation")),
            ),
            self.quick,
        )
        load("power", actions.profiles, self.power)
        load("tailscale", actions.tailscale, self.vpn)

    def lights(self, box, lights):
        if lights:
            section(box, "Brightness")
        for identity, percent in lights:
            name = "Laptop" if identity[1] else identity[2]
            slider(
                row(box),
                name,
                percent,
                lambda v, key=identity: self.submit(
                    partial(display.lights, key, v), lambda _: None, self.message
                ),
            )

    def presets(self, name, item):
        dialog = QDialog(self.owner)
        dialog.setWindowTitle("Resolution · " + name)
        dialog.resize(570, 360)
        outer = QVBoxLayout(dialog)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        content = QWidget()
        box = QVBoxLayout(content)
        scroll.setWidget(content)
        outer.addWidget(scroll)

        def choose(mode):
            dialog.accept()
            self.change(display.Preset(name, item["identity"], mode))

        label = QLabel(f"Resolution  ·  Scaling stays at {item['scale']:.0%}")
        label.setProperty("heading", True)
        box.addWidget(label)
        grid = QGridLayout()
        box.addLayout(grid)
        preferred = (item.get("preferred") or "").split("@")[0]
        for index, mode in enumerate(display.resolutions(item)):
            size = mode.split("@")[0]
            text = size + ("  (preferred)" if size == preferred else "")
            selected = mode == item["mode"]
            control = button(text, partial(choose, mode), selected)
            control.setMinimumHeight(44)
            control.setEnabled(not selected)
            grid.addWidget(control, index // 3, index % 3)
        box.addStretch()
        outer.addWidget(button("Back", dialog.reject))
        dialog.exec()

    def screenshot_settings(self):
        dialog = QDialog(self.owner)
        dialog.setWindowTitle("Screenshot shortcuts")
        box = QVBoxLayout(dialog)
        box.addWidget(QLabel("Print key capture target"))
        current = screenshot_target.target()[0]

        def choose(value):
            screenshot_target.select(value)
            dialog.accept()
            self.refresh()

        for value, label, _ in screenshot_target.TARGETS:
            control = button(label, partial(choose, value), value == current)
            control.setMinimumHeight(44)
            box.addWidget(control)
        box.addWidget(
            button(
                "Change keys in KDE",
                lambda: QProcess.startDetached("systemsettings", ["kcm_keys"]),
            )
        )
        box.addWidget(button("Back", dialog.reject))
        dialog.exec()

    def rdp_settings(self):
        dialog = QDialog(self.owner)
        dialog.setWindowTitle("Next RDP size")
        box = QVBoxLayout(dialog)
        box.setContentsMargins(18, 16, 18, 16)
        box.setSpacing(9)
        section(box, "Next Reminenow work connection only")
        try:
            current = next_size_path().read_text().strip()
        except OSError:
            current = ""

        def choose(value):
            try:
                set_next_size(value)
            except OSError as error:
                QMessageBox.warning(dialog, "Next RDP size", str(error))
                return
            dialog.accept()
            self.refresh()

        for key, title in RDP_SIZES.items():
            control = button(title, partial(choose, key), key == current)
            control.setMinimumHeight(42)
            box.addWidget(control)
        section(box, "Already connected?")
        box.addWidget(
            QLabel(
                "Press Right Ctrl + Space, then choose a size.\n"
                "1   Native       2   Full HD       3   4K       4   16:10\n"
                "Live resizing requires server support."
            )
        )
        box.addWidget(button("Back", dialog.reject))
        dialog.exec()

    def taskbar(self, box, mode):
        label = "Show taskbar" + (" after disconnect" if mode["remote"] else "")
        control = button(
            label + ("  ·  On" if mode["visible"] else "  ·  Auto-hide"),
            lambda: self.command(str(Path(__file__).with_name("remote-panel")), "toggle"),
            mode["visible"],
        )
        control.setToolTip("Resets at login. Remote Desktop keeps the taskbar visible while connected.")
        box.addWidget(control)

    def displays(self, box, outputs):
        labels = row(box)
        section(labels, "Screens")
        labels.addStretch()
        labels.addWidget(button("Identify", self.identify))
        labels.addWidget(button("Restore", partial(self.change, "Restore")))
        labels.addWidget(
            button(
                "KDE Display Settings",
                lambda: QProcess.startDetached("systemsettings", ["kcm_kscreen"]),
            )
        )
        for name, item in outputs.items():
            title = "Laptop" if item["panel"] else name
            line = row(box)
            state = (
                item["mode"].split("@")[0] + f"  ·  {item['scale']:.0%} scale"
                if item["enabled"]
                else "Off"
            )
            line.addWidget(QLabel(title + "  ·  " + state), 1)
            preset = button("Resolution", partial(self.presets, name, item))
            preset.setEnabled(item["enabled"])
            line.addWidget(preset)

        tools = row(box)
        tools.addWidget(
            button(
                "Print  ·  " + screenshot_target.target()[1], self.screenshot_settings
            )
        )
        if (
            os.environ.get("XDG_RUNTIME_DIR")
            and (Path.home() / ".local/bin/reminenow").is_file()
        ):
            try:
                pending = next_size_path().read_text().strip()
            except OSError:
                pending = ""
            title = "Next RDP size"
            if pending and pending in RDP_SIZES:
                title += "  ·  " + RDP_SIZES[pending]
            tools.addWidget(button(title, self.rdp_settings))

        plugin = Path("/usr/share/kwin/scripts/virtualdesktopsonlyonprimary")
        if plugin.is_dir():
            args = (
                "--file",
                "kwinrc",
                "--group",
                "Plugins",
                "--key",
                "virtualdesktopsonlyonprimaryEnabled",
            )
            enabled = run("kreadconfig6", *args, "--default", "false") == "true"

            def toggle_workspaces():
                value = "false" if enabled else "true"
                run("kwriteconfig6", *args, value)
                run("qdbus6", "org.kde.KWin", "/KWin", "org.kde.KWin.reconfigure")

            box.addWidget(
                button(
                    "Keep secondary displays on all workspaces  ·  "
                    + ("On" if enabled else "Off"),
                    lambda: self.execute(toggle_workspaces),
                    enabled,
                )
            )

        if len(outputs) != 2 or sum(o["panel"] for o in outputs.values()) != 1:
            return
        panel, external = display.pair(outputs)
        pos = display.position(outputs)
        extended = pos in display.DIRECTIONS
        section(box, "Display mode")
        modes = row(box)
        for name in ("Laptop only", "Mirror", "Extend", "External only"):
            modes.addWidget(
                button(
                    name,
                    partial(self.change, name),
                    name == pos or (name == "Extend" and extended),
                )
            )
        if not extended:
            return
        section(box, "External screen position")
        directions = row(box)
        for name, arrow in zip(display.DIRECTIONS, ("Left", "Up", "Down", "Right")):
            control = button(name, partial(self.change, name), name == pos)
            control.setIcon(
                control.style().standardIcon(
                    getattr(QStyle.StandardPixmap, "SP_Arrow" + arrow)
                )
            )
            directions.addWidget(control)
        controls = row(box)
        controls.addWidget(
            button(
                "External primary",
                partial(self.change, "Primary"),
                outputs[external]["primary"],
            )
        )
        if self.active:
            controls.addWidget(
                button(
                    "Move window",
                    lambda: self.execute(
                        lambda: windows.request(
                            "move", id=self.active, panel=panel, external=external
                        )
                    ),
                )
            )

    def identify(self):
        self.labels.clear()
        for index, screen in enumerate(QApplication.screens(), 1):
            label = QLabel(
                f"  {index}   {screen.name()}  ",
                None,
                Qt.WindowType.ToolTip | Qt.WindowType.FramelessWindowHint,
            )
            label.setStyleSheet(
                "background: #203450; color: white; font-size: 36px; padding: 20px;"
            )
            label.setScreen(screen)
            label.adjustSize()
            label.move(screen.geometry().center() - label.rect().center())
            label.show()
            self.labels.append(label)
            QTimer.singleShot(2200, label.close)

    def present(self):
        if (
            QMessageBox.question(
                self.owner,
                "Start presentation?",
                "Extend above the laptop and pin the front external window? "
                "This will also silence notifications for three hours, keep the laptop awake "
                "and switch to CopyQ’s temporary presentation history.",
            )
            == QMessageBox.StandardButton.Yes
        ):
            self.change("Above", True)

    def change(self, mode, presentation=False):
        start = monotonic()

        def confirm(result):
            token, after, before = result
            dlg = QMessageBox(self.owner)
            dlg.setWindowTitle("Confirm display change")
            keep = dlg.addButton("Keep layout", QMessageBox.ButtonRole.AcceptRole)
            dlg.addButton("Revert", QMessageBox.ButtonRole.RejectRole)
            timer = QTimer(dlg)

            def tick():
                seconds = 15 - int(monotonic() - start)
                dlg.setText(f"Keep this layout? Reverting in {seconds} seconds.")
                if seconds <= 0:
                    dlg.reject()

            timer.timeout.connect(tick)
            timer.start(250)
            tick()
            dlg.exec()
            timer.stop()
            if dlg.clickedButton() == keep:

                def accept():
                    display.keep(token, after, remember=not presentation)
                    if presentation:
                        return actions.begin(before, after)

                self.execute(accept)
            else:
                self.execute(lambda: display.rollback(token))
                QTimer.singleShot(1500, self.refresh)

        self.execute(lambda: display.change(mode), confirm)

    def audio(self, box, devices):
        for kind, label in [("sink", "Output"), ("source", "Microphone")]:
            rows = [d for d in devices if d[0] == kind]
            if not rows:
                continue
            section(box, label)
            choices = QGridLayout()
            box.addLayout(choices)
            for i, (_, name, desc, selected, muted, level) in enumerate(rows):
                b = button(
                    desc[:32],
                    partial(self.command, "pactl", "set-default-" + kind, name),
                    selected,
                )
                b.setToolTip(desc)
                choices.addWidget(b, i // 2, i % 2)
                if selected:
                    controls = row(box)
                    slider(
                        controls,
                        label,
                        level,
                        lambda v, k=kind, n=name: self.command(
                            "pactl", "set-" + k + "-volume", n, str(v) + "%"
                        ),
                    )
                    controls.addWidget(
                        button(
                            "Unmute" if muted else "Mute",
                            partial(
                                self.command,
                                "pactl",
                                "set-" + kind + "-mute",
                                name,
                                "toggle",
                            ),
                            muted,
                        )
                    )

    def quick(self, box, flags):
        section(box, "Focus and presentation")
        first = row(box)
        for kind, title, active in zip(
            ("quiet", "awake"), ("Do Not Disturb", "Stay awake"), flags
        ):
            items = [("Turn off", 0)] if active else []
            items += [
                ("30 minutes", 1800),
                ("1 hour", 3600),
                ("3 hours", 10800),
                ("Until stopped", "infinity"),
            ]
            popup(
                first,
                title,
                [
                    (
                        text,
                        partial(self.execute, partial(actions.inhibit, kind, duration)),
                    )
                    for text, duration in items
                ],
                active,
            )
        first.addWidget(
            button(
                "End presentation" if flags[2] else "Start presentation",
                partial(self.execute, actions.end) if flags[2] else self.present,
                flags[2],
            )
        )
        second = row(box)
        for title, path in [
            ("Charging", actions.HERE / "dot-charge-ui"),
            ("Network quality test", Path.home() / ".local/bin/connection-check"),
        ]:
            if path.is_file():
                second.addWidget(
                    button(title, lambda p=path: QProcess.startDetached(str(p), []))
                )

    def power(self, box, result):
        section(box, "Power profile")
        current, available = result
        group = row(box)
        for mode in ("power-saver", "balanced", "performance"):
            if mode + ":" in available:
                group.addWidget(
                    button(
                        mode.replace("-", " ").title(),
                        partial(self.command, "powerprofilesctl", "set", mode),
                        mode == current,
                    )
                )

    def vpn(self, box, result):
        state, nodes = result
        group = row(box)
        group.addWidget(QLabel("Tailscale  ·  " + state))
        items = [
            ("No exit node", partial(self.command, "tailscale", "set", "--exit-node="))
        ]
        current = "Exit node"
        for host, selected, online in nodes:
            if selected:
                current = host.split(".")[0]
            items.append(
                (
                    host,
                    partial(self.command, "tailscale", "set", "--exit-node=" + host)
                    if online
                    else None,
                )
            )
        popup(group, current, items)
