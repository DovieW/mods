"""Kubuntu Instant Menu sections, hosted by the existing connection dialog."""

import json
from functools import partial
from pathlib import Path
from time import monotonic

from PyQt6.QtGui import QIcon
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

SECTIONS = {
    "Connections": ("network-wireless", ()),
    "Displays": ("video-display", ("layout", "lights")),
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
        self.owner.setStyleSheet("""
            QPushButton { padding: 4px 9px; border-radius: 6px; border: 1px solid palette(mid); }
            QPushButton:hover, QPushButton:focus { border-color: palette(highlight); }
            QPushButton:pressed, QPushButton[selected="true"] {
                background: palette(highlight); color: palette(highlighted-text); }
            QLabel[heading="true"] { font-weight: bold; padding: 4px 0; }
            QPushButton[tile="true"] { text-align: left; padding: 8px 16px;
                background: palette(alternate-base); font-weight: bold; }
            QPushButton[tile="true"]:pressed, QPushButton[tile="true"][selected="true"] {
                background: palette(highlight); color: palette(highlighted-text); }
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
        self.heading.setProperty("heading", True)
        top.addWidget(self.heading, 1)
        top.addWidget(button("Refresh", self.reload))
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
            b.setMinimumHeight(62)
            fallback = {
                "audio-headphones": QStyle.StandardPixmap.SP_MediaVolume,
                "network-wireless": QStyle.StandardPixmap.SP_DriveNetIcon,
            }.get(icon, QStyle.StandardPixmap.SP_ArrowForward)
            b.setIcon(QIcon.fromTheme(icon, owner.style().standardIcon(fallback)))
            b.setIconSize(QSize(24, 24))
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
        if not entries:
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
            pin.setAccessibleDescription("Connected" if selected else "")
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
        for identity, percent in lights:
            name = ("Laptop" if identity[1] else identity[2]) + " brightness"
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
        dialog.setWindowTitle("Display presets · " + name)
        dialog.resize(540, 460)
        outer = QVBoxLayout(dialog)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        content = QWidget()
        box = QVBoxLayout(content)
        scroll.setWidget(content)
        outer.addWidget(scroll)
        current = item["mode"]
        scale = item["scale"]

        def choose(mode=current, factor=scale):
            dialog.accept()
            self.change(display.Preset(name, item["identity"], mode, factor))

        def group(title, options, columns):
            label = QLabel(title)
            label.setProperty("heading", True)
            box.addWidget(label)
            grid = QGridLayout()
            box.addLayout(grid)
            for i, (text, callback, selected) in enumerate(options):
                control = button(text, callback, selected)
                control.setEnabled(not selected)
                grid.addWidget(control, i // columns, i % columns)

        preferred = (item.get("preferred") or "").split("@")[0]
        group(
            "Resolution",
            [
                (
                    size + ("  (preferred)" if size == preferred else ""),
                    partial(choose, mode),
                    mode == current,
                )
                for mode in display.resolutions(item)
                for size in [mode.split("@")[0]]
            ],
            3,
        )
        group(
            "Refresh rate",
            [
                (mode.split("@")[1] + " Hz", partial(choose, mode), mode == current)
                for mode in item["modes"]
                if mode.split("@")[0] == current.split("@")[0]
            ],
            4,
        )
        group(
            "Scale",
            [
                (f"{value:.0%}", partial(choose, current, value), value == scale)
                for value in sorted({1, 1.25, 1.5, 1.75, 2, scale})
            ],
            5,
        )
        box.addStretch()
        outer.addWidget(button("Back", dialog.reject))
        dialog.exec()

    def displays(self, box, outputs):
        labels = row(box)
        labels.addWidget(QLabel("Screens"), 1)
        labels.addWidget(button("Identify", self.identify))
        labels.addWidget(button("Restore", partial(self.change, "Restore")))
        labels.addWidget(
            button(
                "KDE Display Settings",
                lambda: QProcess.startDetached("systemsettings", ["kcm_kscreen"]),
            )
        )
        targets = {}
        for name, item in outputs.items():
            title = "Laptop" if item["panel"] else name
            line = row(box)
            state = (
                item["mode"].replace("@", " @ ") + f" Hz  ·  {item['scale']:.0%}"
                if item["enabled"]
                else "Off"
            )
            line.addWidget(QLabel(title + "  ·  " + state), 1)
            preset = button("Resolution and scale", partial(self.presets, name, item))
            preset.setEnabled(item["enabled"])
            line.addWidget(preset)
            if item["enabled"]:
                targets[name] = title

        box.addWidget(QLabel("Keep a window on all virtual desktops"))
        pins = row(box)
        generation = self.generation

        def ready(data):
            if generation != self.generation:
                return
            selected = data.get("selected")

            def add(label, target, connector):
                pinned = bool(target and target["pinned"])
                control = button(
                    ("Unpin " if pinned else "Pin ") + label,
                    lambda: self.execute(lambda: windows.pin(target, connector)),
                    pinned,
                )
                control.setEnabled(bool(target))
                if not target:
                    control.setToolTip("Focus a window and reopen Instant Menu.")
                pins.addWidget(control)

            app = data.get("app", "").split(".")[-1][:24]
            add(app or "previous window", selected, "")
            for name, title in targets.items():
                front = data["fronts"].get(name)
                if not selected or front != selected:
                    add(title + " window", front, name)

        self.submit(lambda: windows.request(id=self.active), ready, self.message)

        if len(outputs) != 2 or sum(o["panel"] for o in outputs.values()) != 1:
            return
        panel, external = display.pair(outputs)
        pos = display.position(outputs)
        extended = pos in display.DIRECTIONS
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
