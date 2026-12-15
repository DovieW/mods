"""Feature-owned selection with legacy inheritance until explicitly saved."""

from PySide6.QtWidgets import QComboBox, QFormLayout, QLineEdit, QWidget
import providers as api
from catalog_window import button, label
from accounts import load


class ScreenshotModels(QWidget):
    def __init__(self, state):
        super().__init__()
        self.state = state
        self.form = form = QFormLayout(self)
        form.setRowWrapPolicy(QFormLayout.WrapLongRows)
        form.setContentsMargins(0, 4, 0, 4)
        self.task = QComboBox()
        for key in ("ocr", "translation", "vision"):
            self.task.addItem(api.TASKS[key], key)
        form.addRow("Action", self.task)
        self.model = QComboBox()
        self.model.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
        self.model.setMinimumContentsLength(15)
        form.addRow("Provider and model", self.model)
        self.settings = {}
        for key, name in (
            ("reasoning", "Reasoning effort"),
            ("serviceTier", "Service tier"),
        ):
            self.settings[key] = QComboBox()
            form.addRow(name, self.settings[key])
        self.instructions = QLineEdit()
        self.instructions.setMaxLength(2048)
        form.addRow("Extra instructions", self.instructions)
        self.note = label("")
        form.addRow(self.note)
        save = button("Save for this action", self.save)
        save.setMaximumWidth(save.sizeHint().width() + 12)
        form.addRow("", save)
        self.task.currentIndexChanged.connect(self.reload)
        self.model.currentIndexChanged.connect(self.options)
        self.reload()

    def reload(self):
        self.model.blockSignals(True)
        self.model.clear()
        self.entries = api.catalog(self.state)
        names = load(self.state)
        task = self.task.currentData()
        for alias, row in self.entries.items():
            if task in row["tasks"]:
                self.model.addItem(
                    names[row["provider"]]["name"] + "  ·  " + row["model"], alias
                )
        try:
            current = api.resolve(self.state, "screenshot-tools", task)["alias"]
            self.model.setCurrentIndex(self.model.findData(current))
        except ValueError:
            self.model.setCurrentIndex(-1)
        self.model.blockSignals(False)
        self.options()

    def options(self):
        task = self.task.currentData()
        alias = self.model.currentData()
        row = api.resolve(self.state, "screenshot-tools", task, alias) if alias else {}
        saved = row.get("settings", {})
        for key, field in self.settings.items():
            values = row.get(
                "reasoningChoices" if key == "reasoning" else "serviceTiers", []
            )
            field.clear()
            field.addItems(values)
            field.setCurrentText(saved.get(key, ""))
            self.form.setRowVisible(field, len(values) > 1)
        self.instructions.setText(saved.get("instructions", ""))
        self.note.setText(
            "Choose an available model."
            if not row
            else ""
            if api.allowed(self.state, row["provider"], "screenshot-tools")
            else "Allow this account in AI Providers before use."
        )
        try:
            api.engine()
        except ValueError as exc:
            self.note.setText(str(exc))

    def save(self):
        task = self.task.currentData()
        alias = self.model.currentData()
        if not alias:
            return
        settings = {
            key: f.currentText() for key, f in self.settings.items() if f.count() > 1
        }
        settings["instructions"] = self.instructions.text()
        self.state.set(f"ai.options.screenshot-tools.{task}.{alias}", settings)
        self.state.set(f"ai.override.screenshot-tools.{task}", alias)
        self.note.setText("Saved for " + self.task.currentText() + ".")
