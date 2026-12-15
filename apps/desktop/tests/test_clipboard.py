"""No running CopyQ instance, clipboard or KDE settings are touched."""

import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import clipboard_backend as backend
from activation import request


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(backend, "STATE", tmp_path / "state/session")
    monkeypatch.setattr(backend, "UNITS", tmp_path)
    monkeypatch.setattr(backend, "BIN", tmp_path)
    monkeypatch.setattr(backend, "ROUTE", tmp_path / "override/80-desktop-mods.conf")
    (tmp_path / "copyq").touch()
    (tmp_path / "dot-copyq-history.service").touch()
    run = Mock(return_value=subprocess.CompletedProcess([], 0, b'{"count":1}'))
    monkeypatch.setattr(subprocess, "run", run)
    return run


def test_history_is_display_only():
    assert request("clipboard history", [])["args"] == []
    with pytest.raises(ValueError):
        request("clipboard history", ["--paste", "0"])


def test_private_script_and_limits(isolated):
    rules = "text/.*:1M;image/.*:25M;.*:4M"
    backend.save(
        {"clipboard_mime_size_limit": rules},
        100,
        500,
        "  Private window ",
        "Work\nSample",
    )
    command = isolated.call_args.args[0]
    assert command[1:] == ["eval", "-"]
    script = isolated.call_args.kwargs["input"].decode()
    params = json.loads(script.splitlines()[0].split(" = ", 1)[1][:-1])
    assert params["titles"] == ["private window"]
    assert params["phrases"] == ["work", "sample"]
    assert (
        params["options"]["clipboard_mime_size_limit"]
        == "image/.*:100M;text/.*:1M;.*:4M"
    )
    with pytest.raises(ValueError):
        backend.save({}, 0, 50, "", "")
    assert isolated.call_count == 1


def test_presentation_denies_read_and_pick(isolated):
    backend.STATE.mkdir(parents=True)
    for action in ("list", "pick", "save"):
        with pytest.raises(ValueError, match="isolated"):
            backend.query(action)
    isolated.assert_not_called()


def test_restore_route_and_refuse_unknown_override(isolated):
    backend.route(True)
    assert "mods clipboard history" in backend.ROUTE.read_text()
    backend.route(False)
    assert not backend.ROUTE.exists()
    backend.ROUTE.write_text("custom")
    with pytest.raises(ValueError, match="override"):
        backend.route(True)
    assert backend.ROUTE.read_text() == "custom"
    assert isolated.call_count == 2


def test_reload_failure_restores_route(isolated):
    isolated.side_effect = OSError()
    with pytest.raises(ValueError):
        backend.route(True)
    assert not backend.ROUTE.exists()
