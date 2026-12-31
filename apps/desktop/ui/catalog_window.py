"""Native catalog and detail views, loaded when opening the main window."""
from __future__ import annotations
from pathlib import Path
import sys

from PySide6.QtCore import Qt, QSize, QProcess, QSettings, QEvent
from PySide6.QtGui import QKeySequence, QShortcut
from PySide6.QtWidgets import (
    QApplication, QFrame, QGridLayout, QHBoxLayout, QInputDialog,
    QLabel, QLineEdit, QListWidget, QListWidgetItem, QMainWindow, QMessageBox, QPushButton, QScrollArea, QSplitter, QVBoxLayout, QWidget,
)
from catalog import ACTIONS, MODS, SYSTEM, describe, search
from desktop import apply_theme
from symbols import icon, ACTIONS as ACTION_ICONS

ROUTES = ["Home", "All Mods", "Favorites", "Recent Actions", "AI", "Devices", "Settings", "Diagnostics", "Updates"]
ICONS = ["user-home", "view-grid", "rating", "document-open-recent", "tools-wizard",
         "computer", "preferences-system", "utilities-system-monitor", "system-software-update"]
MOD_ICONS = {
    "window-drag": "transform-move",
    "link-routing": "internet-web-browser",
    "screenshot-tools": "camera-photo", "clipboard": "edit-paste", "safe-keystroke-paste": "input-keyboard",
    "keyboard-shortcuts": "preferences-desktop-keyboard", "battery-charging": "battery",
    "connectivity": "network-wireless", "traffic": "utilities-system-monitor",
    "remote-desktop": "preferences-desktop-remote-desktop", "audio": "audio-volume-high",
    "ai-providers": "tools-wizard", "ai-customization": "preferences-system", "remote-send": "mail-send",
    "routines": "preferences-desktop-keyboard", "browser-integration": "internet-web-browser", "android-integration": "phone",
}


def title(text, size=1.45):
    label = QLabel(text)
    font = label.font()
    font.setPointSizeF(max(10, font.pointSizeF()) * size)
    font.setBold(True)
    label.setFont(font)
    label.setWordWrap(True)
    return label


def label(text):
    value = QLabel(text)
    value.setTextFormat(Qt.TextFormat.PlainText)
    value.setWordWrap(True)
    value.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
    return value


def button(text, click, icon_name=None):
    item = QPushButton(text.replace("&", "&&"))
    if icon_name:
        item.setIcon(icon(icon_name))
    item.clicked.connect(lambda checked=False: click())
    item.setMinimumHeight(34)
    return item


class CatalogWindow(QMainWindow):
    def __init__(self, desktop):
        super().__init__()
        self.desktop = desktop
        self.state = desktop.state
        self.setWindowTitle("Dovie's Desktop Mods")
        self.settings = QSettings("DovieW", "DesktopMods")
        self.resize(1020, 670)
        base = QWidget()
        layout = QVBoxLayout(base)
        layout.setContentsMargins(16, 14, 16, 12)
        layout.setSpacing(12)
        head = QHBoxLayout()
        brand = QLabel()
        brand.setPixmap(QApplication.windowIcon().pixmap(42))
        head.addWidget(brand)
        head.addWidget(title("Desktop Mods", 1.25))
        head.addSpacing(16)
        self.query = QLineEdit()
        self.query.setAccessibleName("Search mods, actions and settings")
        self.query.setPlaceholderText("Search mods, actions and settings     Ctrl+K")
        self.query.setClearButtonEnabled(True)
        self.query.setMinimumHeight(37)
        self.query.addAction(icon("edit-find"), QLineEdit.ActionPosition.LeadingPosition)
        head.addWidget(self.query, 1)
        layout.addLayout(head)
        self.splitter = QSplitter()
        layout.addWidget(self.splitter, 1)
        self.nav = QListWidget()
        self.nav.setAccessibleName("Navigation")
        self.nav.setSpacing(2)
        self.nav.setFrameShape(QFrame.Shape.NoFrame)
        for name, theme in zip(ROUTES, ICONS):
            item = QListWidgetItem(icon(theme), name)
            item.setSizeHint(QSize(155, 40))
            self.nav.addItem(item)
        self.nav.setMinimumWidth(165)
        self.nav.setMaximumWidth(235)
        self.splitter.addWidget(self.nav)
        self.results = QListWidget()
        self.results.setAccessibleName("Results")
        self.results.setIconSize(QSize(22, 22))
        self.results.setMinimumWidth(220)
        self.results.setSpacing(2)
        self.results.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.splitter.addWidget(self.results)
        self.detail = QScrollArea()
        self.detail.setWidgetResizable(True)
        self.detail.setFrameShape(QFrame.Shape.NoFrame)
        self.detail.setMinimumWidth(290)
        self.splitter.addWidget(self.detail)
        self.splitter.setStretchFactor(2, 1)
        self.splitter.setSizes([182, 260, 540])
        self.setCentralWidget(base)
        self.nav.currentRowChanged.connect(self.navigate)
        self.query.textChanged.connect(self.populate)
        self.results.currentItemChanged.connect(self.detail_row)
        self.results.itemClicked.connect(self.click_result)
        self.results.itemActivated.connect(self.activate_result)
        self.results.installEventFilter(self)
        self.query.returnPressed.connect(self.run_current)
        QShortcut(QKeySequence("Ctrl+K"), self, activated=self.focus_search)
        QShortcut(QKeySequence("Escape"), self, activated=self.escape)
        QShortcut(QKeySequence("Ctrl+F"), self, activated=self.focus_search)
        QShortcut(QKeySequence("Ctrl+L"), self, activated=self.results.setFocus)
        if self.settings.contains("geometry"):
            self.restoreGeometry(self.settings.value("geometry"))
        self.nav.setCurrentRow(min(len(ROUTES) - 1, max(0, int(self.settings.value("page", 0)))))

    def focus_search(self):
        self.query.setFocus()
        self.query.selectAll()

    def escape(self):
        if self.query.text():
            self.query.clear()
        else:
            self.close()

    def closeEvent(self, event):
        self.settings.setValue("geometry", self.saveGeometry())
        self.settings.setValue("page", self.nav.currentRow())
        super().closeEvent(event)

    def navigate(self):
        self.query.clear()
        self.populate()

    def open_settings(self, key):
        self.nav.setCurrentRow(1 if key else ROUTES.index("Settings"))
        self.query.clear()
        self.populate(selected=key)

    def populate(self, *_args, selected=None):
        page = ROUTES[self.nav.currentRow()]
        term = self.query.text().strip()
        results = search(term)
        pairs = []
        if term:
            from routines import library
            try:
                if any(term.casefold() in (entry["name"] + " " + entry["id"]).casefold()
                       for entry in library(self.state).values()) and MODS["routines"] not in results:
                    results.insert(0, MODS["routines"])
            except (OSError, ValueError):
                pass
            for row in results:
                pairs += [(row, act["id"]) for act in row["actions"] if term.casefold() in
                          (act["name"] + " " + act["id"]).casefold()]
        elif page == "Recent Actions":
            pairs = [(MODS[ACTIONS[key][0]], key) for key in self.state.get("recent", []) if key in ACTIONS]
            results = []
        elif page == "Favorites":
            results = [MODS[key] for key in self.state.get("favorites", []) if key in MODS]
        elif page in ("AI", "Devices"):
            results = [row for row in results if row["category"] == page]
        elif page == "Home":
            selected_ids = dict.fromkeys([*self.state.get("favorites", []), "screenshot-tools",
                                          "ai-customization", "remote-send", "routines", "safe-keystroke-paste", "keyboard-shortcuts"])
            results = [MODS[key] for key in selected_ids if key in MODS]
        elif page in ("Settings", "Diagnostics", "Updates"):
            self.results.hide()
            self.system_panel(page)
            return
        pairs.extend((row, None) for row in results)
        self.results.show()
        self.results.blockSignals(True)
        self.results.clear()
        focus = 0
        for i, (row, action) in enumerate(pairs):
            identity = row["id"]
            if identity == selected:
                focus = i
            value = describe(row, self.state)
            status = "Unavailable" if not value["available"] else "Enabled" if value["enabled"] else "Disabled"
            text = (ACTIONS[action][1]["name"] if action else row["name"]) + ("  ★" if value["favorite"] else "")
            detail = row["name"] if action else f"{row['category']}  ·  {status}"
            item = QListWidgetItem(icon(MOD_ICONS[identity]), text + "\n" + detail)
            item.setToolTip(row["description"])
            item.setSizeHint(QSize(200, 56))
            item.setData(Qt.ItemDataRole.UserRole, (identity, action))
            self.results.addItem(item)
        self.results.blockSignals(False)
        if pairs:
            self.results.setCurrentRow(focus)
        else:
            layout = self.panel("No matches" if term else page)
            layout.addWidget(label("Try another search." if term else
                                   "Favorite a mod or use an action to find it here later."))
            layout.addStretch()

    def panel(self, name):
        widget = QWidget()
        layout = QVBoxLayout(widget)
        layout.setSpacing(12)
        layout.setContentsMargins(18, 4, 12, 18)
        layout.addWidget(title(name))
        self.detail.setWidget(widget)
        return layout

    def eventFilter(self, watched, event):
        if watched is self.results and event.type() == QEvent.Type.KeyPress and event.key() in (
                Qt.Key.Key_Return, Qt.Key.Key_Enter):
            if not event.isAutoRepeat():
                self.run_current()
            return True
        return super().eventFilter(watched, event)

    def is_tool(self, item):
        name, action = item.data(Qt.ItemDataRole.UserRole)
        return bool(self.query.text().strip() and name == "screenshot-tools" and action)

    def click_result(self, item):
        if self.is_tool(item):
            self.run_current()

    def activate_result(self, item):
        # Some desktops emit activated as well as clicked on a single press.
        if not self.is_tool(item):
            self.run_current()

    def run_current(self, *_args):
        if (item := self.results.currentItem()) and self.results.isVisible():
            identity, action = item.data(Qt.ItemDataRole.UserRole)
            if action:
                self.run(action)
            else:
                self.open_settings(identity)

    def detail_row(self, item, *_):
        if item is None:
            return
        name, selected = item.data(Qt.ItemDataRole.UserRole)
        data = describe(MODS[name], self.state)
        if name == "screenshot-tools" and selected and self.query.text().strip():
            action = ACTIONS[selected][1]
            page = self.panel(action["name"])
            page.addWidget(label(data["name"]))
            launch = button(action["name"], lambda: self.run(selected))
            launch.setEnabled(data["enabled"] and data["available"])
            page.addWidget(launch)
            for warning in data["remediation"]:
                page.addWidget(label(warning))
            page.addWidget(button("Screenshot Tools settings", lambda: self.populate(selected=name)))
            page.addStretch()
            return
        page = self.panel(data["name"])
        page.addWidget(label(data["description"]))
        controls = QHBoxLayout()
        enabled = data["enabled"]
        toggle = button("Disable" if enabled else "Enable", lambda: self.toggle(name))
        toggle.setEnabled(SYSTEM in data["platforms"])
        controls.addWidget(toggle)
        controls.addWidget(button("Remove Favorite" if data["favorite"] else "Add Favorite",
                                  lambda: self.favorite(name), "rating"))
        page.addLayout(controls)
        for warning in data["remediation"]:
            page.addWidget(label(warning))
        if data["limitations"]:
            page.addWidget(label(data["limitations"]))
        if name == "window-drag":
            if enabled and data["available"]:
                from window_drag import render
                render(self, page)
            else:
                page.addStretch()
            return
        if name == "link-routing":
            if enabled and data["available"]:
                from link_window import render
                render(self, page)
            else:
                page.addStretch()
            return
        if name == "routines":
            from routine_window import render
            render(self, page)
            return
        if name == "remote-send":
            from device_window import HomeDictation
            page.addWidget(button("Home dictation", lambda: HomeDictation(self, self.state).exec()))
        page.addWidget(title("Actions", 1.05))
        action_grid = QGridLayout()
        action_grid.setHorizontalSpacing(8)
        action_grid.setVerticalSpacing(7)
        page.addLayout(action_grid)
        for index, action in enumerate(data["actions"]):
            key = action["id"]
            shortcut = data["shortcuts"].get(key)
            if key == "clipboard paste-path":
                shortcut=None  # The live KDE assignment appears in Clipboard settings.
            if key == "screenshot actions":
                shortcut = self.state.get("shortcut", shortcut)
            text = action["name"] + ("    " + shortcut if shortcut else "")
            if key == "clipboard presentation" and SYSTEM == "linux":
                from clipboard_backend import presenting
                text = "Stop presentation and merge clips" if presenting() else "Start presentation mode"
            item = button(text, lambda k=key: self.run(k),
                          ACTION_ICONS.get(key.split()[1]) if key.startswith("screenshot ") else None)
            item.setMinimumHeight(38)
            item.setAccessibleName(text if key == "clipboard presentation" else action["name"])
            item.setEnabled(data["available"] and (enabled or key in ("clipboard cancel", "devices revoke")))
            item.setToolTip("mods " + key)
            if key == selected:
                item.setDefault(True)
            if name == "screenshot-tools":
                if index == 0:
                    action_grid.addWidget(item, 0, 0, 1, 2)
                else:
                    action_grid.addWidget(item, (index + 1) // 2, (index - 1) % 2)
            else:
                action_grid.addWidget(item, index, 0)
        if name == "screenshot-tools":
            if SYSTEM == "linux":
                from capture_window import CaptureSettings
                page.addWidget(title("Screenshot feedback", 1.1))
                controls = CaptureSettings()
                controls.setEnabled(data["available"] and enabled)
                page.addWidget(controls)
            from feature_models import ScreenshotModels
            page.addWidget(title("Model settings",1.1))
            page.addWidget(ScreenshotModels(self.state))
        if name == "clipboard" and SYSTEM == "linux" and enabled and data["available"]:
            from clipboard_window import ClipboardSettings
            page.addWidget(title("History and privacy", 1.1))
            page.addWidget(ClipboardSettings())
        page.addWidget(title("Access and activity", 1.05))
        page.addWidget(label("\n".join("•  " + text for text in data["access"])))
        if enabled and data["background"] != "None":
            page.addWidget(label(data["background"]))
        page.addWidget(label("When disabled  ·  " + data["disabled"]))
        if data["settings"]:
            page.addWidget(label("Settings  ·  " + ", ".join(data["settings"])))
        page.addStretch()

    def system_panel(self, name):
        box = self.panel(name)
        if name == "Updates":
            from main import VERSION
            box.addWidget(label("Installed version " + VERSION))
            box.addWidget(button("Check for Updates", lambda: self.launch(["update", "--check"])))
            box.addWidget(button("Install Stable Update", lambda: self.launch(["update"])))
        elif name == "Diagnostics":
            box.addWidget(label("Inspect installed integrations without starting or restarting them."))
            box.addWidget(button("Run Diagnostics", lambda: self.launch(["doctor"])))
        else:
            box.addWidget(label("Settings are kept on this device. Share only reviewed preferences."))
            box.addWidget(button("Personal Configuration", lambda: self.launch(["config", "status"])))
            box.addWidget(button("Revision History", lambda: self.launch(["config", "history"])))
            from PySide6.QtWidgets import QCheckBox, QComboBox
            theme = QComboBox()
            theme.setAccessibleName("Color scheme")
            for key in ("system", "light", "dark"):
                theme.addItem("Appearance · " + key.title(), key)
            theme.setCurrentIndex(theme.findData(self.state.get("theme", "system")))
            def switch_theme():
                self.state.set("theme", theme.currentData())
                apply_theme(self.state)
            theme.currentIndexChanged.connect(switch_theme)
            box.addWidget(theme)
            notify = QCheckBox("Show action notifications")
            notify.setChecked(self.state.get("notifications", True))
            notify.toggled.connect(lambda value: self.state.set("notifications", value))
            box.addWidget(notify)
        box.addStretch()

    def toggle(self, name):
        try:
            if self.state.enabled(name) and MODS[name]["background"] != "None":
                if QMessageBox.question(self, "Disable " + MODS[name]["name"] + "?", MODS[name]["disabled"],
                                         defaultButton=QMessageBox.StandardButton.No) != QMessageBox.StandardButton.Yes:
                    return
            self.state.toggle(name, not self.state.enabled(name))
            self.populate(selected=name)
        except (ValueError, OSError) as error:
            self.desktop.error(str(error))

    def favorite(self, name):
        self.state.move("favorites", name, name in self.state.get("favorites", []))
        self.populate(selected=name)

    def run(self, action):
        try:
            self.desktop.check(action)
            if action.startswith("drag "):
                self.open_settings("window-drag")
                return
            if action in ("links use", "links status", "links restore"):
                self.open_settings("link-routing")
                return
            if action.startswith("screenshot ") or action in ("ai settings", "clipboard history"):
                self.desktop.present(action, [])
                return
            args = action.split()
            report = ACTIONS[action][1]["outputs"] != ["window"]
            if action == "shortcuts image":
                key, ok = QInputDialog.getText(self, "Image Actions", "New global shortcut",
                                               text=self.state.get("shortcut", "Meta+Alt+I"))
                if not ok:
                    return
                args.append(key)
            elif action in ("ai apply", "ai publish"):
                args = ["ai", "open"]
                report = False
            elif action.startswith(("devices ", "send ")) and action != "devices discover":
                from device_window import Devices
                Devices(self, self.state, action).exec()
                return
            elif action == "clipboard presentation":
                from clipboard_backend import presenting
                args.append("stop" if presenting() else "start")
            elif action in ("clipboard paste", "clipboard paste-path"):
                self.hide()
                report = False
            self.state.recent(action)
            self.launch(args, report)
        except (ValueError, OSError) as error:
            self.desktop.error(str(error))

    def launch(self, args, report=True):
        proc = QProcess(self)
        proc.setProgram(sys.executable)
        proc.setArguments(["-I", "-B", str(Path(__file__).with_name("main.py")), *args])
        def finish(code, _status):
            text = bytes(proc.readAllStandardOutput()).decode(errors="replace").strip()
            if code != 0:
                text = bytes(proc.readAllStandardError()).decode(errors="replace").strip()
                if code != 130:
                    self.desktop.error(text[:400] or "Could not complete the action. Check Diagnostics.")
            elif report and text:
                self.desktop.report(" ".join(args[:2]).title(), text)
            if (args[:2] == ["clipboard", "presentation"] and self.results.isVisible()
                    and self.results.currentItem() and self.results.currentItem().data(Qt.UserRole)[0] == "clipboard"):
                self.populate(selected="clipboard")
            proc.deleteLater()
        proc.finished.connect(finish)
        proc.start()
