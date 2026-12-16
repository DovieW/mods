import base64
from pathlib import Path
import sys
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import providers
import speech
import vault
import transcript_store as store
from state import State
from quick_transcription import QuickTranscription


@pytest.fixture()
def configured(tmp_path, monkeypatch):
    state = State(tmp_path / "profile")
    monkeypatch.setattr(providers, "legacy", lambda: {})
    monkeypatch.setattr(vault, "location", lambda name: tmp_path / name)
    for name in (*speech.LIVE, *speech.BATCH):
        (tmp_path / name).touch()
    return state


def test_accounts_require_individual_grants_and_never_substitute(configured):
    state = configured
    assert speech.status(state)["default"] is None
    for account in (*speech.LIVE, *speech.BATCH):
        state.set("grant.browser-audio." + account, True)
    info = speech.status(state)
    assert {r["kind"] for r in info["choices"]} == set(speech.BATCH) | set(speech.LIVE)
    route = info["default"]
    assert route["model"] == "whisper-large-v3-turbo"
    with patch("tool_provider.send", return_value={"text": "approved"}) as send:
        request = dict(
            **route,
            task="transcribe",
            format="wav",
            audio=base64.b64encode(b"RIFF0000WAVE").decode(),
        )
        assert speech.submit(state, request) == {"text": "approved"}
        assert send.call_args.args[0] == "groq"
        state.set("grant.browser-audio.groq", False)
        with pytest.raises(ValueError):
            speech.submit(state, request)
        assert send.call_count == 1


def test_history_roundtrip_and_conflict(configured):
    item = store.entry("file", "Example", "Transcript", "wav", b"abc")
    store.local(configured, "create", **item)
    key = item["id"]
    doc = store.local(configured, "get", id=key)
    assert doc["parts"][1]["size"] == 3
    store.local(
        configured, "edit", id=key, title="Edited", revision=1, seq=1, text="New value"
    )
    assert store.local(configured, "list", search="new value")[0]["title"] == "Edited"
    with pytest.raises(ValueError):
        store.local(configured, "delete", id=key, revision=1, confirmed=True)
    store.local(configured, "delete", id=key, revision=2, confirmed=True)
    assert not store.local(configured, "list")


def test_quick_transcription(qtbot, configured):
    dialog = QuickTranscription(configured)
    qtbot.addWidget(dialog)
    qtbot.waitUntil(lambda: not dialog.busy)
    assert dialog.account.currentData()["model"] == "whisper-large-v3-turbo"
    assert not dialog.audio.isChecked() and dialog.dictation.isChecked()
    with patch("tool_provider.send", return_value={"text": "local fixture"}):
        dialog.transcribe("file", "Test", "hello".encode(), "wav")
        qtbot.waitUntil(lambda: not dialog.busy)
    assert dialog.list.count() == 1
    dialog.load()
    qtbot.waitUntil(lambda: not dialog.busy)
    assert dialog.editor.toPlainText() == "local fixture"
    assert len(dialog.current["parts"]) == 1


def test_desktop_kol_shared_records(configured, tmp_path, monkeypatch):
    import os
    import subprocess

    program = os.environ.get("KOL_LIBRARY_TEST_BIN")
    if not program:
        pytest.skip("requires a built Kol library host")
    monkeypatch.setenv("TRANSCRIBE_STATE_DIR", str(tmp_path / "isolated-kol"))
    monkeypatch.setattr(store, "executable", lambda name: Path(program))
    item = store.entry("dictation", "Test", "Hello", "wav", b"abc" * 120000)
    receipt = store.kol(action="create", **item)
    record = store.kol(action="get", **receipt)
    assert record["parts"][1]["size"] == 360000
    assert store.kol(action="list", search="Hello")[0]["id"] == receipt["id"]
    update = store.kol(action="edit", **receipt, title="Edited", seq=1, text="Changed")
    with pytest.raises(subprocess.CalledProcessError):
        store.kol(action="edit", **receipt, title="Stale")
    receipt.update(update)
    assert store.kol(action="get", **receipt)["parts"][0]["text"] == "Changed"
    store.kol(action="delete", **receipt, confirmed=True)
    assert store.kol(action="list") == []
