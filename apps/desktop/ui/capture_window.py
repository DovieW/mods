"""Screenshot Tools owns these preferences on KDE. Save each style separately."""

import subprocess

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QButtonGroup,
    QCheckBox,
    QComboBox,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QSlider,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

import capture_settings as settings


class CaptureSettings(QWidget):
    def __init__(self):
        super().__init__()
        self.data = settings.load()
        self.loading = True
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 2, 0, 6)
        self.grant = QCheckBox("Use fast KWin capture for screens, windows and regions")
        self.grant.setToolTip(
            "Allow the local Desktop Mods capture helper to take an on-demand screenshot. Turn off to use the standard KDE tools and the Flameshot editor."
        )
        self.grant.setChecked(settings.registered())
        self.grant.clicked.connect(self.toggle_capture)
        layout.addWidget(self.grant)
        row = QHBoxLayout()
        row.setSpacing(4)
        layout.addLayout(row)
        self.group = QButtonGroup(self)
        self.styles = {}
        for key, name in settings.STYLES.items():
            item = QPushButton(name)
            item.setCheckable(True)
            item.setMinimumHeight(34)
            item.setAccessibleName("Visual feedback, " + name)
            item.clicked.connect(lambda _, k=key: self.select(k))
            self.group.addButton(item)
            row.addWidget(item, 1)
            self.styles[key] = item
        self.fields = {}
        self.form = form = QFormLayout()
        form.setRowWrapPolicy(QFormLayout.WrapLongRows)
        layout.addLayout(form)
        for key, title, options in (
            ("edge", "Edges", settings.EDGES),
            ("corner", "Position", settings.CORNERS),
            ("color", "Color", settings.COLORS),
            ("detail", "Text", {"full": "Describe the result", "short": "Done"}),
        ):
            combo = QComboBox()
            for value, text in options.items():
                combo.addItem(text, value)
            combo.currentIndexChanged.connect(self.save)
            form.addRow(title, combo)
            self.fields[key] = combo
        for key, title, unit, low, high, step in (
            ("thickness", "Glow width", " px", 2, 24, 1),
            ("size", "Checkmark size", " px", 24, 96, 2),
            ("font", "Text size", " px", 11, 28, 1),
            ("opacity", "Intensity", "%", 2, 20, 1),
            ("duration", "Duration", " ms", 100, 2000, 50),
        ):
            spin = QSpinBox()
            spin.setRange(low, high)
            spin.setSingleStep(step)
            spin.setSuffix(unit)
            spin.valueChanged.connect(self.save)
            form.addRow(title, spin)
            self.fields[key] = spin
        row = QHBoxLayout()
        self.sound = QCheckBox("Sound")
        self.notification = QCheckBox("Notification")
        for item in (self.sound, self.notification):
            item.clicked.connect(self.save)
            row.addWidget(item)
        self.preview = QPushButton("Preview")
        self.preview.clicked.connect(self.play)
        row.addWidget(self.preview)
        self.for_style = QLabel()
        form.addRow(self.for_style, row)
        heading = QLabel("Shared by all styles")
        font = heading.font()
        font.setBold(True)
        heading.setFont(font)
        layout.addWidget(heading)
        shared = QFormLayout()
        shared.setRowWrapPolicy(QFormLayout.WrapLongRows)
        layout.addLayout(shared)
        self.tone = QComboBox()
        for key, name in settings.TONES.items():
            self.tone.addItem(name, key)
        self.tone.setCurrentIndex(self.tone.findData(self.data["tone"]))
        self.tone.currentIndexChanged.connect(self.save)
        row = QHBoxLayout()
        row.addWidget(self.tone)
        self.volume = QSlider(Qt.Horizontal)
        self.volume.setRange(1, 100)
        self.volume.setValue(self.data["volume"])
        self.volume.setAccessibleName("Feedback volume")
        self.level = QLabel()
        self.volume.valueChanged.connect(self.save)
        row.addWidget(self.volume, 1)
        row.addWidget(self.level)
        shared.addRow("Tone and volume", row)
        self.message = QLineEdit(self.data["message"])
        self.message.setPlaceholderText("Automatic, e.g. Image copied")
        self.message.setMaxLength(120)
        self.message.editingFinished.connect(self.save)
        shared.addRow("Notification text", self.message)
        help_text = QLabel(
            "Leave blank for the actual result, or include {result} in your message."
        )
        help_text.setWordWrap(True)
        shared.addRow("", help_text)
        self.reduced = QCheckBox("Reduce motion and replace flash with a steady border")
        self.reduced.setChecked(self.data["reduced"])
        self.reduced.clicked.connect(self.save)
        shared.addRow(self.reduced)
        self.status = QLabel()
        self.status.setWordWrap(True)
        layout.addWidget(self.status)
        self.select(self.data["style"], initial=True)

    def toggle_capture(self, checked):
        try:
            settings.register(checked)
            self.status.clear()
        except (OSError, ValueError, subprocess.SubprocessError):
            self.grant.setChecked(settings.registered())
            self.status.setText(
                "KDE could not update the screenshot helper. Check your Desktop Mods installation."
            )

    def select(self, key, initial=False):
        self.loading = True
        self.styles[key].setChecked(True)
        self.data["style"] = key
        self.for_style.setText("For " + settings.STYLES[key])
        prefs = self.data["styles"][key]
        self.fields["duration"].setMaximum(500 if key == "flash" else 2000)
        visible = {
            "none": (),
            "glow": ("edge", "thickness", "color", "duration"),
            "check": ("corner", "size", "color", "duration"),
            "label": ("corner", "font", "detail", "color", "duration"),
            "flash": ("color", "opacity", "duration"),
        }[key]
        for name, item in self.fields.items():
            self.form.setRowVisible(item, name in visible)
            if isinstance(item, QComboBox):
                item.setCurrentIndex(item.findData(prefs[name]))
            else:
                item.setValue(prefs[name])
        self.sound.setChecked(prefs["sound"])
        self.notification.setChecked(prefs["notification"])
        self.loading = False
        self.update_preview()
        if not initial:
            self.save()

    def update_preview(self):
        self.level.setText(f"{self.volume.value()}%")
        enabled = (
            self.data["style"] != "none"
            or self.sound.isChecked()
            or self.notification.isChecked()
        )
        self.preview.setEnabled(enabled)
        self.preview.setToolTip(
            "Try the selected feedback without taking a screenshot"
            if enabled
            else "Enable a visual, sound or notification to preview it"
        )

    def save(self, *_):
        if self.loading:
            return
        self.update_preview()
        prefs = self.data["styles"][self.data["style"]]
        for name, item in self.fields.items():
            prefs[name] = (
                item.currentData() if isinstance(item, QComboBox) else item.value()
            )
        prefs.update(
            sound=self.sound.isChecked(), notification=self.notification.isChecked()
        )
        self.data.update(
            message=self.message.text(),
            reduced=self.reduced.isChecked(),
            tone=self.tone.currentData(),
            volume=self.volume.value(),
        )
        try:
            settings.save(self.data)
            self.status.clear()
        except OSError:
            self.status.setText("Could not save screenshot feedback settings.")

    def play(self):
        self.save()
        if not self.status.text() and not settings.feedback("copied", preview=True):
            self.status.setText(
                "Preview unavailable. Check the installation of Screenshot Tools."
            )
