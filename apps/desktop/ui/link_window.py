"""Link Routing controls in the Desktop Mods catalog."""

from catalog import SYSTEM
from catalog_window import button, label, title
from link_routing import KEY, adapter, apply, chrome, profiles, restore, test_link
from PySide6.QtWidgets import QComboBox, QHBoxLayout


def render(window, page):
    state = window.state
    saved = state.get(KEY) or {}
    page.addWidget(title("Chrome profile", 1.05))
    combo = QComboBox()
    combo.setAccessibleName("Chrome profile")
    page.addWidget(combo)
    message = label("")
    page.addWidget(message)
    try:
        for key, name in profiles(chrome()[1]).items():
            combo.addItem(f"{name}  ·  {key}", key)
    except (OSError, ValueError) as exc:
        page.addWidget(label(str(exc)))
    combo.setPlaceholderText(
        "Choose a profile" if combo.count() else "No Chrome profiles found"
    )
    combo.setCurrentIndex(combo.findData(saved.get("profile", "")))

    def refresh():
        choice = state.get(KEY) or {}
        undo.setEnabled(bool(choice))
        if not choice:
            message.setText("External links follow your system default.")
            return
        if combo.findData(choice["profile"]) < 0:
            message.setText(
                "The saved profile is missing. Choose another or restore defaults."
            )
            return
        backend = adapter()
        active = [
            k.upper()
            for k, v in backend.handlers().items()
            if v.split(";")[0].casefold() == backend.ID.casefold()
        ]
        if set(active) >= {"HTTP", "HTTPS"}:
            message.setText(
                "Routing HTTP and HTTPS to "
                + combo.itemText(combo.findData(choice["profile"]))
                + "."
            )
        else:
            message.setText(
                "Active for "
                + (", ".join(active) or "no web links")
                + ". "
                + (
                    "Choose Link Routing for HTTP and HTTPS in Windows Default apps."
                    if SYSTEM == "windows"
                    else "Choose Use this profile to finish setup."
                )
            )

    def perform(task):
        try:
            task()
            refresh()
        except (OSError, ValueError) as exc:
            message.setText(str(exc))
            undo.setEnabled(bool(state.get(KEY)))

    row = QHBoxLayout()
    use = button(
        "Use this profile", lambda: perform(lambda: apply(state, combo.currentData()))
    )
    use.setEnabled(combo.currentIndex() >= 0)
    combo.currentIndexChanged.connect(lambda index: use.setEnabled(index >= 0))
    row.addWidget(use)
    row.addWidget(button("Test link", lambda: perform(test_link)))
    page.addLayout(row)
    page.addWidget(
        label("Test link opens example.com through the current system default.")
    )
    if SYSTEM == "windows":
        page.addWidget(button("Open Default apps", lambda: perform(adapter().settings)))
    undo = button("Restore defaults", lambda: perform(lambda: restore(state)))
    page.addWidget(undo)
    page.addWidget(
        button("Refresh profiles", lambda: window.open_settings("link-routing"))
    )
    page.addStretch()
    try:
        refresh()
    except (OSError, ValueError) as exc:
        message.setText(str(exc))
