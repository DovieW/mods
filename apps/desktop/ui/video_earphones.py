"""Local, disabled-by-default Linux tray preference for Bluetooth audio handoff."""

from catalog import SCRIPTS
from PySide6.QtCore import QProcess, QSettings


def add_video_earphones(app, menu):
    settings = QSettings("doview", "instant-connect")
    group = menu.addMenu("Bluetooth audio handoff")
    toggle = group.addAction("Use phone earphones for YouTube and mpv")
    toggle.setCheckable(True)
    status = group.addAction("Off")
    status.setEnabled(False)
    process = QProcess(group)

    def read():
        for line in (
            bytes(process.readAllStandardOutput())
            .decode("utf-8", "replace")
            .splitlines()
        ):
            if toggle.isChecked():
                status.setText(line)

    closing = False

    def stopped():
        if closing:
            return
        read()
        if toggle.isChecked():
            toggle.setChecked(False)
            settings.setValue("video-earphones", False)
            if status.text().startswith(("Watching", "Starting")):
                status.setText("Unavailable. Check Instant Connect and audio services.")
        toggle.setEnabled(True)

    def change(checked):
        settings.setValue("video-earphones", checked)
        if checked:
            status.setText("Starting…")
            process.start("/usr/bin/python3", ["-B", str(SCRIPTS / "video_earphones.py")])
        else:
            status.setText("Off")
            toggle.setEnabled(process.state() == QProcess.ProcessState.NotRunning)
            process.closeWriteChannel()

    def shutdown():
        nonlocal closing
        closing = True
        if process.state() != QProcess.ProcessState.NotRunning:
            process.closeWriteChannel()
            process.waitForFinished(1000)

    process.readyReadStandardOutput.connect(read)
    process.finished.connect(stopped)
    process.errorOccurred.connect(
        lambda error: (
            stopped() if error == QProcess.ProcessError.FailedToStart else None
        )
    )
    toggle.triggered.connect(change)
    app.aboutToQuit.connect(shutdown)
    if settings.value("video-earphones", False, type=bool):
        toggle.setChecked(True)
        change(True)
