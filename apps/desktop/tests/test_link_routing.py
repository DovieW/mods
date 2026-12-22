import json
import shutil
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import link_kde as kde
import link_routing as links
import link_windows as windows
from state import State


def test_profile_selection(tmp_path):
    info = {
        k: {"name": "Dovie"}
        for k in ("Default", "Profile 3", "Profile 4", "Guest Profile", "../Default")
    }
    (tmp_path / "Local State").write_text(json.dumps({"profile": {"info_cache": info}}))
    for key in ("Default", "Profile 3", "Guest Profile"):
        (tmp_path / key).mkdir()
        (tmp_path / key / "Preferences").touch()
    assert links.profiles(tmp_path) == {"Default": "Dovie", "Profile 3": "Dovie"}
    with (
        patch.object(links, "chrome", return_value=("chrome", tmp_path)),
        patch.object(links, "adapter") as backend,
    ):
        for key in ("Guest Profile", "Default --test", "../Default", "Profile 4"):
            with pytest.raises(ValueError):
                links.apply(State(tmp_path), key)
        backend.assert_not_called()


def test_windows_registration():
    chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    entries = windows.registration(chrome, "Profile 3")
    assert entries[windows.CLASS + r"\shell\open\command"][""] == (
        f'"{chrome}" --profile-directory="Profile 3" --single-argument %1'
    )
    assert entries[windows.CAP + r"\URLAssociations"] == {
        "http": windows.ID,
        "https": windows.ID,
    }
    assert all("UserChoice" not in key for key in entries)


def test_windows_restore_requires_user_selection(tmp_path):
    state = State(tmp_path / "data")
    state.set(links.KEY, {"profile": "Default"})
    with (
        patch.object(windows, "handlers", return_value={"http": windows.ID}),
        patch.object(windows, "settings") as picker,
    ):
        with pytest.raises(ValueError):
            windows.restore(state)
        picker.assert_called_once()
    assert state.get(links.KEY)["profile"] == "Default"


@pytest.mark.skipif(
    not all(
        shutil.which(p) for p in ("kwriteconfig6", "kreadconfig6", "kbuildsycoca6")
    ),
    reason="KDE 6 required",
)
def test_kde_round_trip(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    for key in ("CONFIG_HOME", "DATA_HOME", "CACHE_HOME"):
        monkeypatch.setenv("XDG_" + key, str(tmp_path / key))
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent")
    state = State(tmp_path / "state")
    before = {"http": "first.desktop", "https": "second.desktop", "Plasma": ""}
    kde.update(before)
    kde.install(state, Path("/usr/bin/google-chrome-stable"), "Profile 3")
    assert kde.handlers() == dict.fromkeys(before, kde.ID)
    assert '"--profile-directory=Profile 3" %U' in kde.entry().read_text()
    if shutil.which("desktop-file-validate"):
        subprocess.run(["desktop-file-validate", kde.entry()], check=True)
    kde.install(state, Path("/usr/bin/google-chrome-stable"), "Default")
    kde.update({"http": "later.desktop"})
    state.toggle("link-routing", False)
    assert kde.handlers() == {**before, "http": "later.desktop"}
    assert not kde.entry().exists()
    assert not state.get(links.KEY)


def test_window_controls(tmp_path, monkeypatch):
    monkeypatch.setenv("QT_QPA_PLATFORM", "offscreen")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    from catalog_window import CatalogWindow
    from desktop import Desktop
    from PySide6.QtWidgets import QApplication, QComboBox, QPushButton

    app = QApplication.instance() or QApplication([])
    state = State(tmp_path / "settings")
    with (
        patch("link_window.chrome", return_value=("chrome", tmp_path)),
        patch(
            "link_window.profiles", return_value={"Default": "One", "Profile 1": "Two"}
        ),
        patch("link_window.apply") as apply,
        patch("link_window.test_link") as test,
    ):
        window = CatalogWindow(Desktop(state))
        window.open_settings("link-routing")
        panel = window.detail.widget()
        buttons = {b.text(): b for b in panel.findChildren(QPushButton)}
        assert not buttons["Use this profile"].isEnabled()
        panel.findChild(QComboBox).setCurrentIndex(1)
        buttons["Use this profile"].click()
        apply.assert_called_once_with(state, "Profile 1")
        buttons["Test link"].click()
        test.assert_called_once()
        window.deleteLater()
        app.processEvents()
