"""Kubuntu Instant Menu sections, hosted by the existing connection dialog."""

from functools import partial
from pathlib import Path
from time import monotonic

from PyQt6.QtCore import Qt, QTimer, QThread, pyqtSignal, QProcess
from PyQt6.QtWidgets import (
    QApplication,
    QDialog,
    QDialogButtonBox,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QListWidget,
    QListWidgetItem,
    QMenu,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSlider,
    QStyle,
    QVBoxLayout,
    QWidget,
)
import instant_actions as actions
import instant_display as display
import instant_windows as windows
from instant_display import run

SECTIONS = ["Connections", "Displays", "Audio", "Quick actions"]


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
        self.prefs = owner.settings
        self.jobs = set()
        self.busy = False
        self.generation = 0
        self.active = None
        self.labels = []
        self.panels = {}
        self.owner.setStyleSheet("""
            QPushButton { padding: 4px 9px; border-radius: 6px; border: 1px solid palette(mid); }
            QPushButton:hover, QPushButton:focus { border-color: palette(highlight); }
            QPushButton:pressed, QPushButton[selected="true"] {
                background: palette(highlight); color: palette(highlighted-text); }
            QPushButton[heading="true"] { text-align: left; font-weight: bold; border: none; }
            QFrame#section { background: palette(alternate-base); border-radius: 10px; }
        """)
        top = row(layout)
        for name in SECTIONS:
            top.addWidget(button(name, partial(self.jump, name)))
        top.addStretch()
        top.addWidget(button("Refresh", self.reload))
        top.addWidget(button("Customize", self.customize))
        scroll = self.scroll = QScrollArea()
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        scroll.setWidgetResizable(True)
        content = QWidget()
        self.stack = QVBoxLayout(content)
        self.stack.setContentsMargins(0, 0, 0, 0)
        self.stack.setSpacing(6)
        self.stack.setAlignment(Qt.AlignmentFlag.AlignTop)
        scroll.setWidget(content)
        layout.addWidget(scroll, 1)
        for name in SECTIONS:
            frame = QFrame()
            frame.setObjectName("section")
            outer = QVBoxLayout(frame)
            body = QWidget()
            inner = QVBoxLayout(body)
            inner.setContentsMargins(3, 0, 3, 4)
            header = button(name, partial(self.toggle, name))
            header.setProperty("heading", True)
            outer.addWidget(header)
            outer.addWidget(body)
            self.panels[name] = frame, header, body, inner
            self.collapse(name, self.prefs.value("collapsed/" + name, False, type=bool))
        self.arrange()
        QApplication.instance().screenAdded.connect(self.screen_changed)
        QApplication.instance().screenRemoved.connect(self.screen_changed)
        self.panels["Connections"][3].addLayout(connections)
        self.panels["Connections"][3].addWidget(owner.auto_close)
        self.parts = {}
        for section, keys in [
            ("Displays", ("layout", "lights")),
            ("Audio", ("audio",)),
            ("Quick actions", ("base", "power", "tailscale")),
        ]:
            for key in keys:
                box = QVBoxLayout()
                self.panels[section][3].addLayout(box)
                self.parts[key] = box
        self.refresh()

    def jump(self, name):
        frame = self.panels[name][0]
        self.prefs.setValue("hidden/" + name, False)
        frame.show()
        self.collapse(name, False)
        QTimer.singleShot(
            0, lambda: self.scroll.verticalScrollBar().setValue(frame.y())
        )

    def screen_changed(self, screen):
        QTimer.singleShot(500, self.refresh)

    def collapse(self, name, collapsed):
        _, header, body, _ = self.panels[name]
        header.setText(("+  " if collapsed else "–  ") + name)
        body.setVisible(not collapsed)
        self.prefs.setValue("collapsed/" + name, collapsed)

    def toggle(self, name):
        self.collapse(name, not self.panels[name][2].isHidden())

    def arrange(self):
        order = self.prefs.value("order", SECTIONS, type=list)
        self.order = list(dict.fromkeys(n for n in order + SECTIONS if n in SECTIONS))
        for n in self.order:
            frame = self.panels[n][0]
            self.stack.removeWidget(frame)
            self.stack.addWidget(frame)
            frame.setVisible(not self.prefs.value("hidden/" + n, False, type=bool))

    def customize(self):
        dlg = QDialog(self.owner)
        dlg.setWindowTitle("Customize Instant Menu")
        layout = QVBoxLayout(dlg)
        layout.addWidget(QLabel("Drag to reorder. Untick to hide."))
        listing = QListWidget()
        listing.setDragDropMode(QListWidget.DragDropMode.InternalMove)
        for name in self.order:
            item = QListWidgetItem(name, listing)
            item.setCheckState(
                Qt.CheckState.Unchecked
                if self.panels[name][0].isHidden()
                else Qt.CheckState.Checked
            )
        layout.addWidget(listing)
        ok = QDialogButtonBox.StandardButton.Ok
        buttons = QDialogButtonBox(ok | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(dlg.accept)
        buttons.rejected.connect(dlg.reject)
        layout.addWidget(buttons)
        if dlg.exec():
            items = [listing.item(i) for i in range(listing.count())]
            self.prefs.setValue("order", [item.text() for item in items])
            for item in items:
                self.prefs.setValue(
                    "hidden/" + item.text(),
                    item.checkState() == Qt.CheckState.Unchecked,
                )
            self.arrange()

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
            name = "Laptop" if identity[1] else identity[2]
            slider(
                row(box),
                name,
                percent,
                lambda v, key=identity: self.submit(
                    partial(display.lights, key, v), lambda _: None, self.message
                ),
            )

    def displays(self, box, outputs):
        labels = row(box)
        for name, item in outputs.items():
            title = "Laptop" if item["panel"] else name
            labels.addWidget(
                QLabel(title + "  ·  " + (item["mode"] if item["enabled"] else "Off"))
            )
        if len(outputs) < 2:
            return
        labels.addWidget(button("Identify", self.identify))
        if len(outputs) != 2 or sum(o["panel"] for o in outputs.values()) != 1:
            labels.addWidget(
                button(
                    "Configure",
                    lambda: QProcess.startDetached("systemsettings", ["kcm_kscreen"]),
                )
            )
            return
        panel, external = display.pair(outputs)
        pos = display.position(outputs)
        extended = pos in display.DIRECTIONS
        modes = row(box)
        for name in ("Laptop only", "Mirror", "Extend", "External only", "Restore"):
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
        generation = self.generation

        def ready(data):
            if generation != self.generation:
                return
            front = data["front"]
            if front:
                controls.addWidget(
                    button(
                        "Unpin window" if front["pinned"] else "Pin window",
                        lambda: self.execute(lambda: windows.pin(front, external)),
                        front["pinned"],
                    )
                )

        self.submit(lambda: windows.request(external=external), ready, self.message)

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
