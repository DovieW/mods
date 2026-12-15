"""Regression checks for the Linux launchers and restoring a saved context report."""
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class LauncherTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform.startswith("linux"), "KDE desktop entries")
    def test_plasma_without_local_bin(self):
        with tempfile.TemporaryDirectory(prefix="home with spaces ") as home:
            local = Path(home) / ".local/bin"
            local.mkdir(parents=True)
            for name in ("ai-customization", "mods"):
                stub = local / name
                stub.write_text('#!/bin/sh\necho "${0##*/}" "$@"\n')
                stub.chmod(0o755)
            entries = {"ai-customization": ["ai-customization"],
                       "mods": ["mods", "mods screenshot actions", "ai-customization"]}
            for name, expected in entries.items():
                entry = ROOT / "packaging" / f"io.github.doview.{name}.desktop"
                commands = [line[5:] for line in entry.read_text().splitlines() if line.startswith("Exec=")]
                outputs = [subprocess.check_output(shlex.split(command), text=True,
                           env={"HOME": home, "PATH": "/usr/bin:/bin"}).strip() for command in commands]
                self.assertEqual(outputs, expected)

    def test_sort_cached_rows_with_missing_counts(self):
        # Isolate the Qt event loop and catch native crashes in the packaged binding.
        subprocess.run([sys.executable, "-c", """
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication, QComboBox
from ai_context_report import ContextReport

app = QApplication([])
report = ContextReport(QComboBox)
report.fill_items({"cached": True, "rows": [
    {"name": "Zulu", "kind": "Skill"},
    {"name": "alpha", "kind": "Skill"},
    {"name": "Other", "kind": "App", "upfront": 20},
    {"name": "Beta", "kind": "App", "upfront": 3},
]})
def names(column):
    report.items.sortItems(column, Qt.SortOrder.AscendingOrder)
    return [report.items.topLevelItem(i).text(0) for i in range(4)]
assert names(0) == ["alpha", "Beta", "Other", "Zulu"]
assert names(2)[-2:] == ["Beta", "Other"]
"""], cwd=ROOT / "mods/ai-customization/scripts", check=True,
                       env=dict(os.environ, QT_QPA_PLATFORM="offscreen"), timeout=15)


if __name__ == "__main__":
    unittest.main()
