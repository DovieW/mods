import json
import sys

try:
    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import (
        QApplication, QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFormLayout,
        QLabel, QMessageBox, QVBoxLayout,
    )
except ImportError:
    sys.exit("Screenshot Tools settings needs PySide6.")


PROVIDERS = {
    "openai": "OpenAI",
    "cerebras": "Cerebras",
    "baseten": "Baseten",
    "groq": "Groq",
    "together": "Together AI",
}
REASONING_LABELS = {"none": "Off", "default": "On", "xhigh": "Extra high", "max": "Maximum"}
TIER_LABELS = {"default": "Standard", "fast": "Fast", "flex": "Flex"}


class SettingsDialog(QDialog):
    def __init__(self, settings):
        super().__init__()
        self.setWindowTitle("Screenshot Tools Settings")
        self.setMinimumWidth(460)
        self.models = {model["alias"]: model for model in settings["models"]}
        self.default_model = settings["model"]
        self.credentials = settings["credentials"]
        self.changes = {}
        self.last_model_by_provider = {}
        self.provider = QComboBox()
        self.model = QComboBox()
        self.reasoning = QComboBox()
        self.tier = QComboBox()
        self.saved_web_search = settings["askWebSearch"]
        self.web_search = QCheckBox("Allow web search in Ask AI")
        self.web_search.setChecked(self.saved_web_search)
        self.web_search.setToolTip("Available when Ask AI uses a supported OpenAI model.")
        self.saved_copy_response = settings["askCopyResponse"]
        self.copy_response = QCheckBox("Automatically copy Ask AI answers")
        self.copy_response.setChecked(self.saved_copy_response)
        self.credential = QLabel()
        self.credential.setTextFormat(Qt.TextFormat.PlainText)
        self.credential.setWordWrap(True)

        form = QFormLayout()
        form.setVerticalSpacing(12)
        form.setFieldGrowthPolicy(QFormLayout.FieldGrowthPolicy.AllNonFixedFieldsGrow)
        form.addRow("&Provider", self.provider)
        form.addRow("&Model", self.model)
        form.addRow("&Reasoning", self.reasoning)
        form.addRow("Service &tier", self.tier)
        form.addRow("Credential", self.credential)
        form.addRow("&Web search", self.web_search)
        form.addRow("Clip&board", self.copy_response)

        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.save)
        buttons.rejected.connect(self.reject)
        self.save_button = buttons.button(QDialogButtonBox.StandardButton.Save)
        self.save_button.setDefault(True)

        description = QLabel("Default model for capture, extract, and Ask AI.")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(24, 20, 24, 20)
        layout.setSpacing(18)
        layout.addWidget(description)
        layout.addLayout(form)
        layout.addWidget(buttons)

        for provider in dict.fromkeys(model["provider"] for model in self.models.values()):
            self.provider.addItem(PROVIDERS[provider], provider)
        selected_provider = self.models[self.default_model]["provider"]
        self.last_model_by_provider[selected_provider] = self.default_model
        self.provider.setCurrentIndex(self.provider.findData(selected_provider))
        self.provider.currentIndexChanged.connect(self.select_provider)
        self.model.currentIndexChanged.connect(self.select_model)
        self.reasoning.activated.connect(lambda: self.change("reasoning", self.reasoning.currentData()))
        self.tier.activated.connect(lambda: self.change("serviceTier", self.tier.currentData()))
        self.web_search.toggled.connect(self.update_save_button)
        self.copy_response.toggled.connect(self.update_save_button)
        self.select_provider()
        self.provider.setFocus()

    def select_provider(self):
        provider = self.provider.currentData()
        self.model.blockSignals(True)
        self.model.clear()
        for alias, model in self.models.items():
            if model["provider"] == provider:
                self.model.addItem(model["model"], alias)
        remembered = self.last_model_by_provider.get(provider)
        if remembered is not None:
            self.model.setCurrentIndex(self.model.findData(remembered))
        self.model.blockSignals(False)
        status = self.credentials[provider]
        if status == "No key configured":
            status += f"\nRun luna-ocr credentials set {provider} to add one."
        self.credential.setText(status)
        self.select_model()

    def select_model(self):
        alias = self.model.currentData()
        model = self.models[alias]
        self.last_model_by_provider[model["provider"]] = alias
        settings = model["current"] | self.changes.get(alias, {})
        reasoning_labels = REASONING_LABELS
        if alias == "baseten-glm-fast":
            reasoning_labels = REASONING_LABELS | {"default": "Provider default"}
        self.set_choices(self.reasoning, model["reasoningChoices"], settings["reasoning"], reasoning_labels)
        self.set_choices(self.tier, model.get("serviceTiers"), settings.get("serviceTier"), TIER_LABELS)
        self.update_save_button()

    @staticmethod
    def set_choices(combo, choices, selected, labels):
        combo.clear()
        for choice in choices or ():
            combo.addItem(labels.get(choice, choice.capitalize()), choice)
        if choices:
            combo.setCurrentIndex(combo.findData(selected))
        else:
            combo.addItem("Provider default")
        combo.setEnabled(bool(choices))

    def change(self, field, value):
        alias = self.model.currentData()
        changes = self.changes.setdefault(alias, {})
        if value == self.models[alias]["current"].get(field):
            changes.pop(field, None)
        else:
            changes[field] = value
        if not changes:
            del self.changes[alias]
        self.update_save_button()

    def update_save_button(self):
        self.save_button.setEnabled(
            bool(self.changes) or self.model.currentData() != self.default_model
            or self.web_search.isChecked() != self.saved_web_search
            or self.copy_response.isChecked() != self.saved_copy_response
        )

    def save(self):
        update = {"models": self.changes}
        alias = self.model.currentData()
        if alias != self.default_model:
            update["model"] = alias
        if self.web_search.isChecked() != self.saved_web_search:
            update["askWebSearch"] = self.web_search.isChecked()
        if self.copy_response.isChecked() != self.saved_copy_response:
            update["askCopyResponse"] = self.copy_response.isChecked()
        print(json.dumps(update), flush=True)
        reply = sys.stdin.readline()
        if reply:
            result = json.loads(reply)
            if result.get("saved"):
                self.accept()
                return
            message = result["error"]
        else:
            message = "Screenshot Tools stopped before confirming the save."
        QMessageBox.warning(self, "Settings could not be saved", message)


if __name__ == "__main__":
    settings = json.loads(sys.stdin.readline())
    app = QApplication(["luna-ocr-settings"])
    app.setApplicationName("Screenshot Tools")
    SettingsDialog(settings).exec()
