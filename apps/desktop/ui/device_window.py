"""Devices and Trust. Confirmation is required for a grant, revocation or selected import."""
from __future__ import annotations

import json
import sys

from PySide6.QtCore import Qt, QThreadPool, Signal, QObject
from PySide6.QtWidgets import (QCheckBox, QComboBox, QDialog, QFileDialog, QFormLayout, QHBoxLayout,
                               QInputDialog, QLineEdit, QMessageBox, QPlainTextEdit, QPushButton, QTabWidget,
                               QVBoxLayout, QWidget)
from catalog_window import button, title, label
import delivery
import outbox
import routes

RIGHTS = {"clipboard": "Copy to clipboard", "paste": "Paste at the cursor", "file": "Deliver files",
          "preferences": "Receive selected preferences"}
SECTIONS = {"appearance": "Appearance", "favorites": "Favorites", "models": "Built-in model defaults"}


class Operation(QObject):
    result = Signal(object, str)

    def __init__(self, function, parent):
        super().__init__(parent)
        self.function = function

    def run(self):
        try:
            result = self.function()
        except Exception as error:
            detail = str(error) if isinstance(error, ValueError) and not isinstance(error, json.JSONDecodeError) else ""
            self.result.emit(None, detail or "Operation unavailable. Check the receiver and network connection.")
        else:
            self.result.emit(result, "")


class Devices(QDialog):
    def __init__(self, parent, state, action, image=None):
        super().__init__(parent)
        self.state = state
        self.job = None
        self.image = image.copy() if image is not None else None
        self.setWindowTitle("Devices and Trust")
        self.resize(685, 660)
        layout = QVBoxLayout(self)
        layout.addWidget(title("Devices and Trust", 1.35))
        layout.addWidget(label("Approve access once per device. Content stays encrypted between endpoints."))
        self.targets = QComboBox()
        self.targets.setAccessibleName("Paired devices")
        self.targets.setPlaceholderText("No paired devices")
        self.targets.currentIndexChanged.connect(self.selected)
        layout.addWidget(self.targets)
        self.detail = label("")
        layout.addWidget(self.detail)
        self.tabs = QTabWidget()
        layout.addWidget(self.tabs, 1)
        devices = self.tab("Connection")
        devices.addWidget(label("Use the direct Tailnet route first when available. The notification method controls the relay inbox."))
        form = QFormLayout()
        self.route = QComboBox()
        self.mode = QComboBox()
        for value, text in [("auto", "Direct, then relay"), ("direct", "Direct only"), ("relay", "Relay only")]:
            self.route.addItem(text, value)
        for value, text in [("auto", "WebSocket with polling fallback"), ("websocket", "WebSocket only"),
                            ("polling", "HTTPS polling")]:
            self.mode.addItem(text, value)
        form.addRow("Route", self.route)
        form.addRow("Notifications", self.mode)
        devices.addLayout(form)
        self.configure = button("Save Connection Preferences", self.save)
        self.check = button("Check Connection and Folders", self.status)
        devices.addWidget(self.configure)
        devices.addWidget(self.check)
        devices.addWidget(button("Find Tailnet Computers", lambda: self.start(delivery.discover)))
        self.forget = button("Revoke Device…", self.revoke)
        devices.addWidget(self.forget)
        devices.addStretch()
        pairing = self.tab("Pair")
        fields = QFormLayout()
        self.name = QLineEdit()
        self.name.setPlaceholderText("A label for this device")
        self.invitation = QLineEdit()
        self.invitation.setEchoMode(QLineEdit.EchoMode.Password)
        self.invitation.setPlaceholderText("Invitation or Browser profile ID")
        fields.addRow("Name", self.name)
        fields.addRow("Invitation", self.invitation)
        pairing.addLayout(fields)
        self.permissions = self.choices(pairing, RIGHTS)
        self.link = QCheckBox("Add a route to the selected device using its existing key")
        pairing.addWidget(self.link)
        self.work = QCheckBox("Issue a work-only invitation through Cloudflare Access")
        pairing.addWidget(self.work)
        self.personal = QLineEdit()
        self.personal.setAccessibleName("Personal Mods Relay address for phone")
        self.personal.setPlaceholderText("Phone address for the same Mods Relay · https://host.tailnet.ts.net:port")
        pairing.addWidget(self.personal)
        pair = QHBoxLayout()
        pair.addWidget(button("Create Invitation", self.create))
        pair.addWidget(button("Accept Invitation", self.approve))
        pairing.addLayout(pair)
        pairing.addWidget(label("Use the other device’s invitation before it expires. Keep the code private. To pair Browser Mods, enter its profile ID here and approve sections under Preferences."))
        pairing.addStretch()
        sending = self.tab("Send")
        self.folder = QLineEdit()
        self.folder.setPlaceholderText("Destination alias, for example Downloads")
        self.folder.setAccessibleName("Destination folder alias")
        sending.addWidget(self.folder)
        sending.addWidget(label("Copy places content on the receiver’s clipboard. Paste also sends a paste shortcut in its current unlocked session. Files go only to an approved folder."))
        self.copy = button("Copy Image" if self.image else "Copy Clipboard", self.send)
        self.paste = button("Paste Image at Cursor" if self.image else "Paste Clipboard at Cursor",
                            lambda: self.send(paste=True))
        self.file = button("Save Image to Folder" if self.image else "Select and Send File…", lambda: self.send(save=True))
        for item in [self.copy, self.paste, self.file]:
            sending.addWidget(item)
        self.recent = QComboBox()
        self.recent.setAccessibleName("Recent deliveries")
        sending.addWidget(self.recent)
        actions = QHBoxLayout()
        actions.addWidget(button("Check Receipt", lambda: self.reconcile(True)))
        actions.addWidget(button("Resume Upload", lambda: self.reconcile(False)))
        sending.addLayout(actions)
        sending.addStretch()
        sharing = self.tab("Preferences")
        sharing.addWidget(label("Choose what to share. Keys, permissions, instructions, endpoints and history always stay local."))
        self.sections = self.choices(sharing, SECTIONS)
        self.publish = button("Share Selected Sections", self.share)
        sharing.addWidget(self.publish)
        sharing.addWidget(button("Approve Browser Profile from Pair Tab", self.browser))
        self.receive = button("Preview Incoming Settings", self.fetch)
        sharing.addWidget(self.receive)
        sharing.addStretch()
        access = self.tab("Work Access")
        access.addWidget(label("The office network and a device credential are both required. The credential is encrypted for this login and used only for the dedicated gateway."))
        self.client = QLineEdit()
        self.secret = QLineEdit()
        for widget in [self.client, self.secret]:
            widget.setEchoMode(QLineEdit.EchoMode.Password)
        fields = QFormLayout()
        fields.addRow("Client ID", self.client)
        fields.addRow("Client secret", self.secret)
        access.addLayout(fields)
        access.addWidget(button("Save or Replace Work Credential", self.access))
        access.addWidget(label("To receive on this work PC, save the credential first. Then enroll with a one-time Mods Relay token. This token expires in five minutes."))
        self.enrollment = QLineEdit()
        self.enrollment.setEchoMode(QLineEdit.EchoMode.Password)
        self.enrollment.setAccessibleName("One-time Mods Relay enrollment token")
        self.enrollment.setPlaceholderText("One-time enrollment token")
        access.addWidget(self.enrollment)
        self.enroll_button = button("Enroll this PC in Mods Relay", self.enroll)
        access.addWidget(self.enroll_button)
        access.addStretch()
        self.message = QPlainTextEdit()
        self.message.setAccessibleName("Connection results")
        self.message.setReadOnly(True)
        self.message.setPlaceholderText("Connection and delivery results appear here.")
        self.message.setMaximumHeight(132)
        layout.addWidget(self.message)
        self.close_button = button("Close", self.reject)
        layout.addWidget(self.close_button, 0, Qt.AlignmentFlag.AlignRight)
        self.refresh()
        self.tabs.setCurrentIndex(2 if action.startswith("send ") else
                                  {"devices trust": 1, "devices invite": 1, "devices share": 3, "devices fetch": 3,
                                   "devices access": 4}.get(action, 0))
        for item in self.findChildren(QPushButton):
            item.setAutoDefault(False)

    def tab(self, name):
        page = QWidget()
        self.tabs.addTab(page, name)
        return QVBoxLayout(page)

    def choices(self, panel, options):
        result = {}
        row = QHBoxLayout()
        for index, (key, text) in enumerate(options.items()):
            if index == 2 and len(options) > 3:
                panel.addLayout(row)
                row = QHBoxLayout()
            result[key] = QCheckBox(text)
            row.addWidget(result[key])
        panel.addLayout(row)
        return result

    def checked(self, choices):
        return [key for key, widget in choices.items() if widget.isChecked()]

    def refresh(self):
        relay = delivery.receiver(self.state).get("relay_url")
        self.enroll_button.setEnabled(not relay)
        self.enrollment.setEnabled(not relay)
        self.personal.setVisible(relay == routes.WORK)
        self.work.setVisible(relay != routes.WORK)
        previous = self.targets.currentData()
        self.targets.blockSignals(True)
        self.targets.clear()
        self.rows = delivery.inventory(self.state)
        for group, title in [("sending", "Send to"), ("receiving", "Receive from"), ("browser", "Browser")]:
            for device, value in self.rows[group].items():
                self.targets.addItem(f"{title}   ·   {value['name']}   ·   {device[:8]}", (group, device))
        self.targets.blockSignals(False)
        self.targets.setCurrentIndex(max(0, self.targets.findData(previous)))
        self.selected()

    def selected(self):
        group, key = self.targets.currentData() or ("sending", None)
        row = self.rows[group].get(key, {})
        sending = group == "sending" and bool(row) and not row.get("revoked")
        grants = row.get("allow", [])
        self.selected_id = key
        self.detail.setText("   ·   ".join(row.get("routes", []) + grants + row.get("scopes", []))
                            or "Pair an approved device to begin.")
        self.configure.setEnabled(sending)
        self.check.setEnabled(sending)
        self.forget.setEnabled(bool(row))
        self.link.setEnabled(bool(row) and group != "browser")
        self.link.setChecked(False)
        self.route.setEnabled(sending)
        self.mode.setEnabled(sending and "relay" in row.get("routes", []))
        self.route.setCurrentIndex(self.route.findData(row.get("route", "auto")))
        self.mode.setCurrentIndex(self.mode.findData(row.get("mode", "auto")))
        self.copy.setEnabled(sending and "clipboard" in grants)
        self.paste.setEnabled(sending and "paste" in grants)
        self.file.setEnabled(sending and "file" in grants)
        self.publish.setEnabled(group == "browser" or group == "receiving" and "preferences" in grants)
        self.receive.setEnabled(sending and "preferences" in grants)
        self.recent.clear()
        for item in self.rows["recent"]:
            if item["device"] == key:
                self.recent.addItem(f"{item['state']}   ·   {item['id']}", item["id"])

    def start(self, fn, callback=None):
        if self.job is not None:
            return
        self.tabs.setEnabled(False)
        self.targets.setEnabled(False)
        self.close_button.setEnabled(False)
        self.message.setPlainText("Working…")
        self.job = Operation(fn, self)
        self.callback = callback
        self.job.result.connect(self.operation_finished, Qt.ConnectionType.QueuedConnection)
        QThreadPool.globalInstance().start(self.job.run)

    def operation_finished(self, result, error):
        self.job.deleteLater()
        self.job = None
        self.tabs.setEnabled(True)
        self.targets.setEnabled(True)
        self.close_button.setEnabled(True)
        self.refresh()
        if error:
            self.message.setPlainText(error)
        elif self.callback:
            self.message.clear()
            self.callback(result)
        else:
            self.message.setPlainText(json.dumps(result, indent=2, ensure_ascii=False))

    def reject(self):
        if not self.job:
            super().reject()

    def save(self):
        policy, mode = self.route.currentData(), self.mode.currentData()
        self.start(lambda: routes.configure(self.state, self.selected_id, policy, mode))

    def status(self):
        self.start(lambda: outbox.capabilities(self.state, self.selected_id))

    def revoke(self):
        key = self.selected_id
        if QMessageBox.question(self, "Revoke this device?", "Stop all approved actions on every route?",
                                defaultButton=QMessageBox.StandardButton.No) == QMessageBox.StandardButton.Yes:
            self.start(lambda: delivery.revoke(self.state, key))

    def create(self):
        name, grants = self.name.text(), self.checked(self.permissions)
        link = self.selected_id if self.link.isChecked() else None
        personal = None if self.personal.isHidden() else self.personal.text().strip().rstrip("/")
        work = personal is None and self.work.isChecked()
        self.start(lambda: delivery.invite(name, grants, link, work, personal), self.display_code)

    def display_code(self, result):
        dialog = QDialog(self)
        dialog.setWindowTitle("Private invitation")
        box = QVBoxLayout(dialog)
        box.addWidget(label("Expires in five minutes. Share privately with this device only."))
        code = QPlainTextEdit(result)
        code.setReadOnly(True)
        code.setAccessibleName("Private pairing code")
        box.addWidget(code)
        box.addWidget(button("Done", dialog.accept))
        dialog.resize(575, 340)
        dialog.exec()

    def approve(self):
        name, grants = self.name.text(), self.checked(self.permissions)
        code = self.invitation.text().strip()
        link = self.selected_id if self.link.isChecked() else None
        self.invitation.clear()
        self.start(lambda: routes.accept(self.state, code, name, grants, link))

    def browser(self):
        scope = self.checked(self.sections)
        device = self.invitation.text().strip()
        name = self.name.text().strip()
        if not device:
            device, ok = QInputDialog.getText(self, "Browser Profile", "Profile ID from Browser Mods")
            if not ok:
                return
        if not name:
            name, ok = QInputDialog.getText(self, "Browser Profile", "Profile label")
            if not ok:
                return
        self.start(lambda: delivery.browser_client(self.state, device, name, scope))

    def share(self):
        sections = self.checked(self.sections)
        self.start(lambda: delivery.share(self.state, self.selected_id, sections))

    def fetch(self):
        device = self.selected_id
        def review(value):
            self.message.setPlainText(json.dumps(value["settings"], indent=2))
            if QMessageBox.question(self, "Import preferences?", json.dumps(value["settings"], indent=2),
                                    defaultButton=QMessageBox.StandardButton.No) == QMessageBox.StandardButton.Yes:
                self.start(lambda: delivery.fetch(self.state, device, value["id"]))
        self.start(lambda: delivery.fetch(self.state, device), review)

    def enroll(self):
        token = self.enrollment.text().strip()
        self.enrollment.clear()
        self.start(lambda: delivery.enroll_work(self.state, token))

    def access(self):
        values = self.client.text().strip(), self.secret.text().strip()
        self.client.clear()
        self.secret.clear()
        self.start(lambda: routes.provision(*values))

    def reconcile(self, status):
        selected = self.recent.currentData()
        if selected:
            self.start(lambda: outbox.transfer(self.state, selected, status_only=status))

    def send(self, *, save=False, paste=False):
        try:
            alias = self.folder.text().strip() if save else None
            if save and not alias:
                self.message.setPlainText("Enter a destination alias. Check Connection lists available folders.")
                return
            source, snapshot = None, None
            if self.image:
                import image_source
                snapshot = (image_source.encode(self.image), "image", "Screenshot.png", "image/png")
            elif save:
                source = QFileDialog.getOpenFileName(self, "Send File")[0]
                if not source:
                    return
            else:
                snapshot = delivery.clipboard()
            self.start(lambda: delivery.send(self.state, self.selected_id, source=source,
                                             snapshot=snapshot, paste=paste, folder=alias))
        except (ValueError, OSError) as error:
            self.message.setPlainText(str(error))

class HomeDictation(QDialog):
    """Remote Send owns the local phone approvals, app rules and RDP binding."""

    def __init__(self, parent, state):
        super().__init__(parent)
        self.state = state
        self.setWindowTitle("Home dictation · Remote Send")
        self.resize(520, 540)
        home = QVBoxLayout(self)
        home.addWidget(title("Home dictation", 1.25))
        home.addWidget(label("Approved phones can check recent input and paste into the focused editor. "
                             "Enable Follow this PC from Home in Android Remote Send."))
        prefs = state.get("home.dictation", {})
        self.phones = {}
        for key, device in delivery.inventory(state)["receiving"].items():
            if "paste" in device.get("allow", []):
                check = QCheckBox(f"{device['name']} · {key[:8]}")
                check.setChecked(key in prefs.get("phones", []))
                home.addWidget(check)
                self.phones[key] = check
        if not self.phones:
            home.addWidget(label("Pair a phone with paste access in Remote Send → Devices & Trust."))
        self.binding = QLineEdit()
        binding = "Remote Desktop client name" if sys.platform == "win32" else "Exact Remmina window caption"
        self.binding.setAccessibleName(binding)
        self.binding.setPlaceholderText(binding + " (optional)")
        home.addWidget(label(binding + " · Leave blank to block remote sessions."))
        home.addWidget(self.binding)
        self.phone_binding = QLineEdit(prefs.get("phone_binding", ""), self)
        self.phone_binding.setAccessibleName("Phone RDP client name")
        self.phone_binding.setVisible(sys.platform == "win32")
        if sys.platform == "win32":
            home.addWidget(label("Phone RDP client name · Use the distinct CLIENTNAME from the phone session. Leave blank to disable."))
            home.addWidget(self.phone_binding)
        home.addWidget(label("App rules apply to all approved phones. Enter is on by default. "
                             "Use one executable and enter, paste or block per line. Site rules can override all except block."))
        self.rules = QPlainTextEdit()
        self.rules.setAccessibleName("App rules")
        self.rules.setPlaceholderText("chrome.exe paste" if sys.platform == "win32" else "chrome paste")
        home.addWidget(self.rules)
        home.addWidget(button("Save Home Dictation", self.save_home))
        self.binding.setText(prefs.get("binding", ""))
        self.rules.setPlainText("\n".join(f"{app} {mode}" for app, mode in prefs.get("apps", {}).items()))
        self.message = label("")
        home.addWidget(self.message)
        home.addWidget(button("Close", self.reject))
        for item in self.findChildren(QPushButton):
            item.setAutoDefault(False)

    def save_home(self):
        apps = {}
        for line in self.rules.toPlainText().splitlines():
            if not line.strip():
                continue
            fields = line.strip().lower().rsplit(None, 1)
            if (len(fields) != 2 or fields[1] not in {"block", "paste", "enter"} or
                    fields[0] in apps or any(c in fields[0] for c in "/\\*")):
                self.message.setText("Use one unique executable name followed by enter, paste or block.")
                return
            apps[fields[0]] = fields[1]
        current = delivery.inventory(self.state)["receiving"]
        phones = [key for key, check in self.phones.items()
                  if check.isChecked() and "paste" in current.get(key, {}).get("allow", [])]
        phone = self.phone_binding.text().strip()
        binding = self.binding.text().strip()
        if phone and phone.casefold() == binding.casefold():
            self.message.setText("Use distinct RDP client names for the phone and Remmina.")
            return
        self.state.set("home.dictation", dict(phones=sorted(phones), apps=apps, binding=binding, phone_binding=phone))
        self.message.setText("Home dictation saved.")
