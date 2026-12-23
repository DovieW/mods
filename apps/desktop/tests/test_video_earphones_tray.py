import os
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.skipif(sys.platform != "linux", reason="Kubuntu tray")
def test_video_tray_opt_in_and_teardown(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (scripts / "video_earphones.py").write_text(
        'import sys\nprint("Watching fixture", flush=True)\nsys.stdin.read()\n'
    )
    subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
from pathlib import Path
from PySide6.QtCore import QSettings, QProcess
from PySide6.QtWidgets import QApplication, QMenu
from PySide6.QtTest import QTest
import video_earphones
video_earphones.SCRIPTS = Path(sys.argv[1])
app = QApplication([])
menu = QMenu()
video_earphones.add_video_earphones(app, menu)
group = menu.actions()[0].menu()
toggle, status = group.actions()
process = group.findChild(QProcess)
assert not toggle.isChecked() and process.state() == QProcess.NotRunning
toggle.trigger()
for _ in range(100):
    QTest.qWait(20)
    if status.text() == "Watching fixture":
        break
assert status.text() == "Watching fixture"
assert QSettings("doview", "instant-connect").value("video-earphones", type=bool)
toggle.trigger()
assert process.waitForFinished(2000) or process.state() == QProcess.NotRunning
assert not toggle.isChecked() and status.text() == "Off"
assert not QSettings("doview", "instant-connect").value("video-earphones", type=bool)
""",
            str(scripts),
        ],
        cwd=Path(__file__).resolve().parents[1] / "ui",
        env={
            **os.environ,
            "XDG_CONFIG_HOME": str(tmp_path),
            "QT_QPA_PLATFORM": "offscreen",
        },
        check=True,
        timeout=15,
    )
