"""Local routine controls in the Desktop catalog. Do not run integrations on the Qt thread."""
from __future__ import annotations

from datetime import datetime
import json
from threading import Event

from PySide6.QtCore import QThread, Signal
from PySide6.QtWidgets import QFileDialog, QComboBox, QHBoxLayout, QInputDialog, QLineEdit, QMessageBox

from catalog_window import button, label, title
from routines import command, details, library, run, sdk, status


class Work(QThread):
    complete = Signal(str)

    def __init__(self, owner, function):
        super().__init__(owner)
        self.operation = function
        self.cancel = Event()

    def run(self):
        message = ""
        try:
            result = self.operation(self.cancel)
            if "code" in result and result["code"] not in ("ok", "cancelled"):
                message = f"Stopped with {result['code']}. Check Recent runs and the mod’s settings."
            if "unavailable" in result and result["unavailable"]:
                if result.get("status") == "disconnected" or result.get("shared") is False:
                    message = "Sharing stopped. A pending update on an offline route may remain available for up to 24 hours."
                else:
                    message = "Some devices were offline. Use Deliver again after reconnecting."
        except (ValueError, OSError):
            message = "Check the routine, publisher and device settings."
        except Exception:
            message = "Could not complete the request. Review Diagnostics."
        self.complete.emit(message)


def render(owner, page):
    state = owner.state
    try:
        group = library(state)
        info = status(state)
    except (ValueError, OSError):
        page.addWidget(label("Check the local routine library and signed configuration."))
        return
    job = getattr(owner, "routine_work", None)

    def start(fn):
        previous = getattr(owner, "routine_work", None)
        if previous and previous.isRunning():
            return
        worker = Work(owner, fn)
        owner.routine_work = worker
        worker.complete.connect(lambda text: owner.desktop.error(text) if text else None)

        def refresh():
            owner.routine_work = None
            item = owner.results.currentItem()
            if item and item.data(256)[0] == "routines":
                owner.populate(selected="routines")
            worker.deleteLater()

        worker.finished.connect(refresh)
        worker.start()
        owner.populate(selected="routines")

    def invoke(verb, args=()):
        start(lambda _cancel: command("routines " + verb, list(args), state))

    if job and job.isRunning():
        page.addWidget(label("In progress…"))
        page.addWidget(button("Cancel run", job.cancel.set))
        return
    selector = QComboBox()
    selector.setAccessibleName("Routine")
    page.addWidget(selector)
    detail = label("")
    page.addWidget(detail)
    fields = QLineEdit()
    fields.setAccessibleName("Routine inputs in JSON")
    fields.setPlaceholderText('Inputs in JSON, for example {"minutes": 30}')
    page.addWidget(fields)
    actions = QHBoxLayout()
    page.addLayout(actions)
    current = selector.currentData

    def execute():
        try:
            params = json.loads(fields.text() or "{}")
        except ValueError:
            owner.desktop.error("Enter valid JSON for the inputs.")
            return
        key = current()
        start(lambda cancel: run(state, key, params, cancel))

    run_btn = button("Run", execute)
    enabled = button("Disable", lambda: invoke("enable" if current() in state.get("routines.disabled", []) else "disable", [current()]))
    remove = button("Remove", lambda: invoke("remove", [current()]))
    for control in (run_btn, enabled, remove):
        actions.addWidget(control)

    def preview():
        key = current()
        if key is None:
            return
        owner.current_routine = key
        plan = details(state, group, key)
        lines = [plan.get("description", "")]
        if plan["requires"]:
            lines.append("Needs " + ", ".join(plan["requires"]))
        if plan.get("inputs"):
            lines.append("Inputs " + json.dumps(plan["inputs"]))
        for step in plan["steps"]:
            text = step["title"]
            if "if" in step:
                text += " " + step["if"]["result"] + " = " + str(step["if"]["equals"])
            if "delayMs" in step:
                text += f" {step['delayMs']} ms"
            if step.get("availability", "ready") != "ready":
                text += " · " + step["availability"].replace("-", " ")
            lines.append("    " * step["depth"] + text)
        fields.clear()
        fields.setVisible(bool(plan.get("inputs")))
        enabled.setText("Enable routine" if key in state.get("routines.disabled", []) else "Disable routine")
        remove.setVisible(any(item["id"] == key for item in state.get("routines.local", [])))
        run_btn.setEnabled(plan["enabled"])
        detail.setText("\n".join(filter(None, lines)))

    for key, entry in group.items():
        selector.addItem(entry["name"], key)
    term = owner.query.text().strip().casefold()
    selected = next((key for key, item in group.items() if term and
                     term in (item["name"] + " " + key).casefold()), getattr(owner, "current_routine", ""))
    selector.setCurrentIndex(max(0, selector.findData(selected)))
    selector.currentIndexChanged.connect(preview)
    preview()

    def add():
        choices = {item["title"]: key for key, item in sdk.CATALOG.items() if item["platform"] == "desktop"}
        chosen, ok = QInputDialog.getItem(owner, "New routine", "Action", list(choices), editable=False)
        if ok:
            name, ok = QInputDialog.getText(owner, "New routine", "Routine name", text=chosen)
            if ok and name.strip():
                invoke("add", [name.strip(), choices[chosen]])

    page.addWidget(button("New routine", add))
    page.addWidget(title("Configuration", 1.05))
    page.addWidget(label(info["status"].capitalize() + (" · revision " + str(info["revision"]) if info["revision"] else "")))
    if info.get("candidate") and not info["publisher"]:
        def trust():
            if QMessageBox.question(owner, "Trust publisher?", "Match this fingerprint before enabling automatic updates.\n\n"
                                    + info["candidate"]) == QMessageBox.StandardButton.Yes:
                invoke("trust", [info["candidate"]])
        page.addWidget(button("Review publisher", trust))
    if info.get("publisher"):
        page.addWidget(label(info["publisher"]))
        page.addWidget(button("Disconnect publisher", lambda: invoke("disconnect")))
        from delivery import inventory
        peers = inventory(state)
        for device, client in {**peers["browser"], **peers["receiving"]}.items():
            if device in peers["receiving"] and "preferences" not in client["allow"]:
                continue
            shared = device in info["access"]
            text = ("Stop sharing with " if shared else "Share routines with ") + client["name"] + " · " + device[:8]
            page.addWidget(button(text, lambda d=device, v=shared: invoke("unshare" if v else "share", [d])))
        def select_vault():
            folder = QFileDialog.getExistingDirectory(owner, "Choose a vault with Obsidian Mods")
            if folder:
                invoke("share-vault", [folder])
        page.addWidget(button("Share with a local Obsidian vault…", select_vault))
        for folder in info["vaults"]:
            from pathlib import Path
            stop = button("Stop sharing with " + Path(folder).name, lambda path=folder: invoke("unshare-vault", [path]))
            stop.setToolTip(folder)
            page.addWidget(stop)
        page.addWidget(button("Deliver again", lambda: invoke("deliver")))
    page.addWidget(title("Recent runs", 1.05))
    log = state.get("routines.history", [])
    page.addWidget(label(f"{len(log)} of 200 kept on this device"))
    for report in log[:10]:
        when = datetime.fromtimestamp(report["at"]).strftime("%b %d, %H:%M")
        steps = " · ".join(e["action"] + " " + e["code"] for e in report["steps"])
        name = group.get(report["id"], {}).get("name", report["id"])
        page.addWidget(label(f"{when}   {name} · {report['code']} · {report['ms']} ms\n{steps}"))
    page.addStretch()
