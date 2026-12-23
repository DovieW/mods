"""Desktop entry points owned by the existing Qt session."""
from PySide6.QtWidgets import QMenu, QSystemTrayIcon
from catalog import SYSTEM


def install_tray(app, desktop):
    tray = QSystemTrayIcon(app.windowIcon(), app)
    tray.setToolTip("Dovie’s Desktop Mods")
    # QSystemTrayIcon does not take ownership of its context menu.
    menu = QMenu()
    for label, action in (
        ("Open Desktop Mods", "home"),
        ("Image Actions", "screenshot actions"),
        ("Quick Transcription", "quick transcription"),
        ("AI Providers", "ai settings"),
        ("Settings", "settings"),
    ):
        entry = menu.addAction(label)
        entry.triggered.connect(lambda checked=False, name=action: desktop.present(name, []))
    if SYSTEM == "linux":
        from video_earphones import add_video_earphones
        add_video_earphones(app, menu)
    menu.setDefaultAction(menu.actions()[0])
    tray.setContextMenu(menu)

    def activate(reason):
        if reason == QSystemTrayIcon.ActivationReason.Trigger:
            desktop.present("home", [])

    tray.activated.connect(activate)
    app.aboutToQuit.connect(tray.hide)
    # Qt also registers visible icons when the tray host starts after login.
    tray.show()
    return tray, menu
