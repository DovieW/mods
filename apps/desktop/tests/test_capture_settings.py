"""KDE capture uses a dedicated executable and a local, opt-in result cue."""

from pathlib import Path
import json
import runpy
import sys
from unittest.mock import Mock
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import capture_settings as prefs
from capture_window import CaptureSettings
from activation import request

script = (
    Path(prefs.__file__).resolve().parents[1]
    / "platforms/linux/scripts/screenshot-feedback"
)


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))


def test_new_profile_is_silent_even_when_previewed(qapp):
    widget = CaptureSettings()
    assert widget.styles["none"].isChecked()
    assert not widget.preview.isEnabled() and not prefs.path().exists()
    assert all(
        not row["sound"] and not row["notification"]
        for row in widget.data["styles"].values()
    )
    assert not prefs.feedback("copied")
    assert not prefs.registered()


def test_independent_styles_and_shared_preferences(qapp, monkeypatch):
    widget = CaptureSettings()
    widget.sound.click()
    widget.tone.setCurrentIndex(1)
    widget.volume.setValue(57)
    widget.message.setText("Ready — {result}")
    widget.message.editingFinished.emit()
    widget.styles["glow"].click()
    widget.fields["thickness"].setValue(15)
    widget.notification.click()
    widget.styles["check"].click()
    widget.fields["size"].setValue(65)
    widget.styles["label"].click()
    widget.fields["font"].setValue(19)
    widget.styles["flash"].click()
    widget.fields["opacity"].setValue(12)
    widget.reduced.click()
    restored = CaptureSettings()
    assert restored.reduced.isChecked() and restored.styles["flash"].isChecked()
    assert restored.fields["opacity"].value() == 12
    assert restored.fields["duration"].maximum() == 500
    assert not restored.sound.isChecked() and not restored.notification.isChecked()
    for style, field, value in (
        ("label", "font", 19),
        ("check", "size", 65),
        ("glow", "thickness", 15),
    ):
        restored.styles[style].click()
        assert restored.fields[field].value() == value
        assert not restored.fields[field].isHidden()
    assert restored.notification.isChecked() and not restored.sound.isChecked()
    restored.styles["none"].click()
    assert not restored.notification.isChecked() and restored.sound.isChecked()
    assert restored.tone.currentIndex() == 1 and restored.volume.value() == 57
    assert restored.message.text() == "Ready — {result}"
    assert restored.preview.isEnabled()
    launch = Mock(return_value=True)
    monkeypatch.setattr(prefs, "feedback", launch)
    restored.preview.click()
    launch.assert_called_once_with("copied", preview=True)
    assert prefs.path().stat().st_mode & 0o077 == 0


def test_malformed_options_are_safe():
    prefs.path().parent.mkdir(parents=True)
    prefs.path().write_text("not json")
    assert prefs.load() == prefs.normalize(None)
    raw = {
        "style": ["bad"],
        "tone": "unknown",
        "volume": False,
        "message": "*" * 999,
        "styles": {
            "flash": {"opacity": 95, "duration": 3000},
            "none": {"sound": "false"},
        },
    }
    prefs.path().write_text(json.dumps(raw))
    loaded = prefs.load()
    assert loaded["style"] == "none" and loaded["styles"]["flash"]["opacity"] == 8
    assert not loaded["styles"]["none"]["sound"] and len(loaded["message"]) == 120
    assert loaded["volume"] == 30


def test_grant_owned_and_reversible(tmp_path, monkeypatch):
    exe = tmp_path / ".local/lib/desktop-mods/current/mods-kde-capture"
    exe.parent.mkdir(parents=True)
    exe.touch(mode=0o700)
    cache = Mock()
    monkeypatch.setattr(prefs.subprocess, "run", cache)
    prefs.register(True)
    assert prefs.registered()
    assert f'Exec="{exe}" monitor' in prefs.entry()
    assert "org.kde.KWin.ScreenShot2" in prefs.entry()
    assert "python" not in prefs.entry()
    prefs.register(False)
    assert not prefs.registered()
    assert cache.call_count == 2
    prefs.registration().write_text("another application")
    with pytest.raises(ValueError):
        prefs.register(True)
    assert prefs.registration().read_text() == "another application"


def test_only_explicit_editor_request():
    assert request("screenshot capture", ["--edit"])["args"] == ["--edit"]
    for args in (["--edit", "file"], ["--unknown"]):
        with pytest.raises(ValueError):
            request("screenshot capture", args)


def test_silent_outcomes_and_shared_tones(monkeypatch):
    code = runpy.run_path(str(script))
    runner = Mock()
    monkeypatch.setattr(prefs.subprocess, "run", runner)
    assert code["main"](["copied"]) == 0
    assert code["main"](["unknown"]) == 2
    assert not runner.called
    audio = code["audio"]
    assert len({audio(tone, 15) for tone in prefs.TONES}) == len(prefs.TONES)
    data = prefs.normalize(
        {"message": "<ready> {result}", "styles": {"none": {"notification": True}}}
    )
    code["extras"](data, data["styles"]["none"], "Text copied", True)
    args = runner.call_args.args[0]
    assert args[-1] == "&lt;ready&gt; Text copied" and "--" in args
    runner.reset_mock()
    runner.return_value.stdout = b"b true"
    code["extras"](data, data["styles"]["none"], "Image copied", False)
    assert runner.call_count == 1 and "busctl" in runner.call_args.args[0][0]


def test_cancel_does_not_call_fallback(monkeypatch):
    import image_source

    monkeypatch.setattr(image_source, "SYSTEM", "linux")
    monkeypatch.setattr(prefs, "region", lambda: b"")
    fallback = Mock(side_effect=AssertionError)
    monkeypatch.setattr(image_source.subprocess, "run", fallback)
    assert image_source.capture()[0].isNull()
    assert not fallback.called


def test_cues_are_bound_to_original_logical_target():
    targets = runpy.run_path(str(script))["targets"]
    screens = [("above", (-100, -900, 1600, 900)), ("below", (0, 0, 1600, 900))]
    assert [t["name"] for t in targets("all", screens)] == ["above", "below"]
    assert [t["name"] for t in targets("screen above", screens)] == ["above"]
    assert not list(targets("screen unplugged", screens))
    assert not list(targets("rect 20 30 -1 200", screens))
    assert not list(targets("unknown", screens))
    assert [
        (t["name"], t["x"], t["y"]) for t in targets("rect 100 -30 90 50", screens)
    ] == [
        ("above", 200, 870),
        ("below", 100, -30),
    ]


def test_page_feedback_only_returns_visual_preferences(capsys):
    prefs.save({"style": "label", "message": "private"})
    assert runpy.run_path(str(script))["main"](["copied", "--page"]) == 0
    value = json.loads(capsys.readouterr().out)
    assert value["message"] == "Image copied"
    assert value["style"] == "label"
    assert not ({"tone", "notification", "volume", "sound"} & value.keys())
