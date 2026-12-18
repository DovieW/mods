import base64
from io import BytesIO
from pathlib import Path
import json
import os
import sys
from unittest.mock import Mock
from urllib.error import HTTPError

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import providers
from state import State
import tool_identity as identity
import tool_provider as api
import vault


PIN = {"name": "kol", "sha256": "1" * 64}
PEER = ("kol", PIN)
AUDIO = {
    "v": 1,
    "client": "kol",
    "op": "transcribe",
    "provider": "openai",
    "model": "gpt-transcribe",
    "data": {
        "audio": base64.b64encode(b"RIFF0000WAVEfmt ").decode(),
        "format": "wav",
        "language": "auto",
        "prompt": "Fixture name",
    },
}
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\npixels").decode()


@pytest.fixture()
def state(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "legacy", lambda: {})
    monkeypatch.setattr(vault, "location", lambda provider: tmp_path / provider)
    monkeypatch.setattr(
        vault, "read", lambda provider: pytest.fail("unexpected vault read")
    )
    monkeypatch.setattr(
        api, "build_opener", lambda *_: pytest.fail("unexpected request")
    )
    for name in ("groq", "openai"):
        (tmp_path / name).touch()
    return State(tmp_path / "prefs")


def test_compatible_endpoint_is_selected_by_grant_not_request(state, monkeypatch):
    base = "https://service.example/v1"
    key = vault.binding("custom", base)
    state.set("provider.custom", {"base": base, "model": "test"})
    vault.location(key).touch()
    assert key not in api.status(state, *PEER)["providers"]
    state.set("grant.kol." + key, [PIN])
    assert api.status(state, *PEER)["providers"][key]["base"] == base
    send = Mock(
        return_value={
            "choices": [{"message": {"content": "done"}, "finish_reason": "stop"}]
        }
    )
    monkeypatch.setattr(api, "send", send)
    request = dict(
        AUDIO,
        op="text",
        provider=key,
        model="test",
        data={"instructions": "edit", "input": "ok"},
    )
    assert api.dispatch(request, state, PEER)["text"] == "done"
    assert send.call_args.args[-1] == base + "/chat/completions"
    with pytest.raises(api.Rejected):
        api.dispatch(dict(request, endpoint="https://other.example"), state, PEER)
    state.set("provider.custom", {"base": "https://other.example", "model": "test"})
    with pytest.raises(api.Rejected):
        api.dispatch(request, state, PEER)
    send.assert_called_once()


def test_grant_per_binary_client_and_model(state, monkeypatch):
    send = Mock(
        return_value={"text": "hello", "usage": {"seconds": 2, "internal": "no"}}
    )
    monkeypatch.setattr(api, "send", send)
    status = {"v": 1, "client": "kol", "op": "status"}
    before = api.dispatch(status, state, PEER)
    assert not before["providers"]["openai"]["configured"]
    state.set("grant.kol.openai", True)
    with pytest.raises(api.Rejected, match="access_denied"):
        api.dispatch(AUDIO, state, PEER)
    state.set("grant.kol.openai", [PIN])
    assert api.dispatch(status, state, PEER)["providers"]["openai"]["configured"]
    for changes in (
        {"client": "imagegen"},
        {"v": True},
        {"endpoint": "elsewhere"},
        {"model": "unknown"},
        {"op": "image"},
        {"provider": "groq", "model": "whisper-large-v3"},
        {"data": {**AUDIO["data"], "headers": {}}},
        {"data": {**AUDIO["data"], "audio": "?"}},
    ):
        with pytest.raises(api.Rejected):
            api.dispatch({**AUDIO, **changes}, state, PEER)
    with pytest.raises(api.Rejected, match="access_denied"):
        api.dispatch(AUDIO, state, ("kol", {**PIN, "name": "transcribe"}))
    send.assert_not_called()
    assert api.dispatch(AUDIO, state, PEER) == {
        "text": "hello",
        "segments": [],
        "usage": {"seconds": 2},
    }
    provider, path, (raw, mime) = send.call_args.args
    assert (provider, path) == ("openai", "/audio/transcriptions")
    assert (
        b'name="language' not in raw and b"Fixture name" in raw and "multipart/" in mime
    )
    assert b"Fixture name" not in state.db.read_bytes()
    state.set("enabled.ai-providers", False)
    with pytest.raises(api.Rejected, match="access_denied"):
        api.dispatch(AUDIO, state, PEER)
    state.set("enabled.ai-providers", True)
    original = api.speech

    def revoke(*args):
        state.set("grant.kol.openai", False)
        return original(*args)

    monkeypatch.setattr(api, "speech", revoke)
    with pytest.raises(api.Rejected, match="access_denied"):
        api.dispatch(AUDIO, state, PEER)
    assert send.call_count == 1


def test_task_constraints(state, monkeypatch):
    send = Mock(
        return_value={
            "output": [
                {
                    "type": "message",
                    "content": [{"type": "output_text", "text": "reply"}],
                }
            ]
        }
    )
    monkeypatch.setattr(api, "send", send)
    state.set("grant.kol.openai", [PIN])
    text = {
        **AUDIO,
        "op": "text",
        "model": "gpt-6-luna",
        "data": {"input": "sample", "instructions": "edit"},
    }
    assert api.dispatch(text, state, PEER)["text"] == "reply"
    assert json.loads(send.call_args.args[2][0])["store"] is False
    send.return_value["status"] = "incomplete"
    with pytest.raises(api.Rejected, match="^unconfirmed$"):
        api.dispatch(text, state, PEER)
    send.return_value = {
        "choices": [{"finish_reason": "stop", "message": {"content": "groq"}}]
    }
    state.set("grant.kol.groq", [PIN])
    assert (
        api.dispatch(
            {**text, "provider": "groq", "model": "openai/gpt-oss-20b"}, state, PEER
        )["text"]
        == "groq"
    )
    assert send.call_args.args[1] == "/chat/completions"
    send.return_value["choices"][0]["finish_reason"] = "length"
    with pytest.raises(api.Rejected, match="^unconfirmed$"):
        api.dispatch(
            {**text, "provider": "groq", "model": "openai/gpt-oss-20b"}, state, PEER
        )
    send.return_value = {"value": "temporary"}
    assert api.dispatch(
        {**AUDIO, "model": "gpt-live-transcribe", "data": {}}, state, PEER
    ) == {"session": "temporary"}
    assert send.call_args.args[1] == "/realtime/client_secrets"
    with pytest.raises(api.Rejected):
        api.dispatch(
            {
                **text,
                "model": "gpt-6.3-astra",
                "data": {**text["data"], "service_tier": "ultrafast"},
            },
            state,
            PEER,
        )
    send.return_value = {"error": "sensitive detail"}
    with pytest.raises(api.Rejected, match="^unconfirmed$"):
        api.dispatch(text, state, PEER)


def test_images_allow_only_supported_arguments(state, monkeypatch):
    pin = {**PIN, "name": "imagegen"}
    state.set("grant.imagegen.openai", [pin])
    send = Mock(return_value={"data": [{"b64_json": PNG}]})
    monkeypatch.setattr(api, "send", send)
    req = {
        "v": 1,
        "client": "imagegen",
        "op": "image",
        "provider": "openai",
        "model": api.IMAGES[0],
        "data": {
            "prompt": "fixture",
            "references": [],
            "markup": None,
            "mask": None,
            "settings": {"size": "1024x1024"},
        },
    }

    def perform(**changes):
        return api.dispatch(
            {**req, "data": {**req["data"], **changes}}, state, ("imagegen", pin)
        )

    assert perform() == {"image": PNG, "format": "png", "usage": {}}
    assert (
        send.call_args.args[1] == "/images/generations"
        and json.loads(send.call_args.args[2][0])["n"] == 1
    )
    assert perform(references=[PNG], mask=PNG)["image"] == PNG
    assert (
        send.call_args.args[1] == "/images/edits"
        and b'name="mask"' in send.call_args.args[2][0]
    )
    for bad in (
        {"settings": {"model": "other"}},
        {"settings": {"n": 8}},
        {"settings": {"size": "4000x4000"}},
        {"mask": PNG},
        {"references": [PNG], "mask": PNG, "markup": PNG},
    ):
        with pytest.raises(api.Rejected):
            perform(**bad)
    assert send.call_count == 2


def test_fixed_transport_never_exposes_failures(monkeypatch, state):
    monkeypatch.setattr(vault, "read", lambda _: "fixture")
    state.set("grant.kol.openai", [PIN])
    opener = Mock()

    def factory(redirect):
        assert (
            redirect is providers.NoRedirect and redirect().redirect_request() is None
        )
        return opener

    monkeypatch.setattr(api, "build_opener", factory)
    for code, expected in (
        (429, "provider_429"),
        (503, "unconfirmed"),
        (302, "unconfirmed"),
    ):
        opener.open.side_effect = HTTPError(
            "https://example.invalid", code, "private", {}, None
        )
        with pytest.raises(api.Rejected, match=f"^{expected}$"):
            api.dispatch(AUDIO, state, PEER)
    assert opener.open.call_count == 3
    req = opener.open.call_args.args[0]
    assert req.full_url == "https://api.openai.com/v1/audio/transcriptions"
    assert req.get_header("Authorization") == "Bearer fixture"


def test_kol_update_keeps_installation_access_and_ui_revoke(state, tmp_path, monkeypatch, qtbot):
    exe = tmp_path / ("kol.exe" if os.name == "nt" else "kol")
    magic = b"MZ" if os.name == "nt" else b"\x7fELF"
    exe.write_bytes(magic + b"1")
    exe.chmod(0o700)
    app, pin = identity.selected(exe)
    assert app == "kol"
    monkeypatch.setattr(identity, "discover", lambda: {"kol": [pin], "imagegen": []})
    window = providers.ProviderWindow(state)
    qtbot.addWidget(window)
    qtbot.waitUntil(lambda: bool(window.pins))
    window.keys.setCurrentIndex(window.keys.findData("openai"))
    window.perms["imagegen"].click()
    assert not identity.admitted(state, app, "openai", pin)
    window.perms["kol"].click()
    assert identity.admitted(state, app, "openai", pin)
    exe.write_bytes(magic + b"2")
    assert identity.admitted(state, app, "openai", identity.selected(exe)[1])
    other = tmp_path / "other" / exe.name
    other.parent.mkdir()
    other.write_bytes(exe.read_bytes())
    other.chmod(0o700)
    assert not identity.admitted(state, app, "openai", identity.selected(other)[1])
    assert not identity.admitted(state, app, "groq", pin)
    window.perms["kol"].click()
    assert not identity.admitted(state, app, "openai", pin)
    exe.write_bytes(b"#!/bin/sh")
    with pytest.raises(ValueError):
        identity.selected(exe)


@pytest.mark.skipif(sys.platform != "linux", reason="Linux user package layout")
def test_only_current_version_inherits_kol_slot(tmp_path, monkeypatch):
    import pwd
    from types import SimpleNamespace

    monkeypatch.setattr(pwd, "getpwuid", lambda uid: SimpleNamespace(pw_dir=str(tmp_path)))
    local = tmp_path / ".local"
    link = local / "bin" / "transcribe"
    link.parent.mkdir(parents=True)
    versions = []
    for version in ("3.0.1", "3.0.2"):
        exe = local / "opt" / f"kol-v{version}" / "usr/bin/transcribe"
        exe.parent.mkdir(parents=True)
        exe.write_bytes(b"\x7fELF" + version.encode())
        exe.chmod(0o700)
        versions.append(exe)
    link.symlink_to(versions[0])
    approved = identity.selected(link)
    link.unlink()
    link.symlink_to(versions[1])
    assert identity.selected(versions[1]) == approved
    assert identity.selected(versions[0]) != approved


def test_kol_legacy_grant_stays_build_only(state, tmp_path, monkeypatch):
    exe = tmp_path / ("kol.exe" if os.name == "nt" else "kol")
    magic = b"MZ" if os.name == "nt" else b"\x7fELF"
    exe.write_bytes(magic + b"1")
    exe.chmod(0o700)
    _, (installation, build) = identity.selected(exe, include_build=True)
    assert "sha256" in build and "installation" in installation
    monkeypatch.setattr(identity, "caller", lambda **kw: identity.selected(exe, **kw))
    state.set("grant.kol.openai", [build])
    state.set("grant.kol.groq", [installation])
    peer = api.identify_client(state)
    assert identity.admitted(state, "kol", "openai", peer[1])
    assert identity.admitted(state, "kol", "groq", peer[1])
    exe.write_bytes(magic + b"2")
    peer = api.identify_client(state)
    assert not identity.admitted(state, "kol", "openai", peer[1])
    assert identity.admitted(state, "kol", "groq", peer[1])
    assert state.get("grant.kol.openai") == [build]
    state.set("grant.kol.openai", False)
    assert api.identify_client(state) == ("kol", installation)
    state.set("grant.kol.groq", False)
    assert not identity.admitted(state, "kol", "groq", peer[1])


def test_imagegen_stays_build_only(tmp_path):
    exe = tmp_path / ("imagegen.exe" if os.name == "nt" else "imagegen")
    magic = b"MZ" if os.name == "nt" else b"\x7fELF"
    exe.write_bytes(magic + b"1")
    exe.chmod(0o700)
    app, original = identity.selected(exe, include_build=True)
    assert app == "imagegen" and "sha256" in original
    exe.write_bytes(magic + b"2")
    assert identity.selected(exe)[1] != original


def test_stream_requires_completion_and_escapes_preview(monkeypatch):
    output = BytesIO()
    monkeypatch.setattr(api, "sys", Mock(stdout=Mock(buffer=output)))
    partial = b'data: {"type":"response.output_text.delta","delta":"a\\nb"}\n\n'
    final = b'data: {"type":"response.completed","response":{"status":"completed"}}\n'
    assert api.stream_response(BytesIO(partial + final)) == {"status": "completed"}
    assert output.getvalue() == b'@{"delta":"a\\nb"}\n'
    for ending in (b"", b'data: {"type":"response.incomplete"}\n'):
        with pytest.raises(api.Rejected):
            api.stream_response(BytesIO(partial + ending))


def test_accounts_roundtrip_and_endpoint_change(state, monkeypatch):
    import accounts

    config = dict(
        kind="custom",
        base="http://localhost:8010/v1",
        protocol="chat",
        name="Local",
        keyless=True,
        models={"paint": ["Images"], "chat": ["Text"], "read": ["Vision"]},
    )
    key = accounts.save(state, config)
    assert accounts.save(state, dict(config, name="Office"), key) == key
    other = accounts.save(state, config)
    assert other != key
    pin = {"name": "imagegen", "sha256": "f" * 64}
    state.set("grant.imagegen." + key, [pin])
    peer = ("imagegen", pin)
    status = api.dispatch(dict(v=2, client="imagegen", op="status"), state, peer)[
        "providers"
    ]
    assert status[key]["models"] == {"image": ["paint"]} and other not in status
    send = Mock(return_value={"data": [{"b64_json": PNG}]})
    monkeypatch.setattr(api, "send", send)
    request = dict(
        v=2,
        client="imagegen",
        op="image",
        provider=key,
        model="paint",
        data=dict(prompt="test", settings={}, references=[], mask=None, markup=None),
    )
    assert api.dispatch(request, state, peer)["image"] == PNG
    assert send.call_args.args[-1] == config["base"] + "/images/generations"
    assert send.call_args.kwargs == {"keyless": True}
    changed = accounts.save(state, dict(config, base="http://localhost:8020/v1"), key)
    assert changed != key and key not in accounts.load(state)
    for target in (key, changed, other):
        with pytest.raises(api.Rejected):
            api.dispatch(dict(request, provider=target), state, peer)
    assert send.call_count == 1
    with pytest.raises(ValueError):
        accounts.save(state, dict(config, base="https://example.org"))


def test_snapshot_and_task_revoke(state, monkeypatch, qtbot):
    monkeypatch.setattr(identity, "discover", lambda: {"kol": [PIN], "imagegen": []})
    window = providers.ProviderWindow(state)
    qtbot.addWidget(window)
    qtbot.waitUntil(lambda: bool(window.pins))
    window.bulk(True)
    assert identity.admitted(state, "kol", "openai", PIN)
    assert not identity.admitted(state, "imagegen", "openai")
    window.toggle_task("transcribe", False)
    with pytest.raises(api.Rejected, match="access_denied"):
        api.dispatch(AUDIO, state, PEER)
    window.scanned({"kol": [dict(PIN, sha256="2" * 64)], "imagegen": []})
    assert "Renew" in window.perms["kol"].text()
    window.bulk(False)
    assert not identity.admitted(state, "kol", "openai", PIN)


def test_custom_kol_v1_and_v2(state, monkeypatch):
    import accounts

    base = "http://127.0.0.1:7000/v1"
    cfg = dict(
        kind="custom",
        base=base,
        protocol="responses",
        keyless=True,
        name="Test",
        models={"tiny": ["Text"]},
    )
    key = accounts.save(state, cfg)
    state.set("grant.kol." + key, [PIN])
    legacy = vault.binding("custom", base)
    assert legacy in api.status(state, *PEER)["providers"]
    assert key in api.status(state, *PEER, 2)["providers"]
    send = Mock(
        return_value={
            "output": [
                {"type": "message", "content": [{"type": "output_text", "text": "ok"}]}
            ]
        }
    )
    monkeypatch.setattr(api, "send", send)
    req = dict(
        AUDIO,
        op="text",
        provider=legacy,
        model="tiny",
        data={"instructions": "test", "input": "x"},
    )
    assert api.dispatch(req, state, PEER)["text"] == "ok"
    accounts.save(state, cfg)
    with pytest.raises(api.Rejected):
        api.dispatch(req, state, PEER)


def test_screenshot_feature_settings(state, qtbot):
    from feature_models import ScreenshotModels
    import inference

    panel = ScreenshotModels(state)
    qtbot.addWidget(panel)
    panel.instructions.setText("Keep columns")
    panel.settings["serviceTier"].setCurrentText("default")
    panel.save()
    assert (
        providers.resolve(state, "screenshot-tools", "ocr")["settings"]["instructions"]
        == "Keep columns"
    )
    assert not providers.resolve(state, "screenshot-tools", "vision")["settings"]
    with pytest.raises(ValueError):
        inference.screenshot(
            state, dict(task="ocr", alias="luna", body={"model": "gpt-6-luna"})
        )


def test_browser_choices_and_revoke(state, monkeypatch):
    state.set("grant.browser-text.openai", True)
    choices = providers.browser(
        dict(action="mods-provider-status", protocol=1, choices=True), state
    )["choices"]
    assert all(c["provider"] == "openai" for c in choices)
    req = dict(
        action="mods-provider-text",
        protocol=1,
        text="test",
        instructions="Explain",
        selection="luna",
        provider="openai",
        model="gpt-6-luna",
        options={"reasoning": "low", "serviceTier": "fast"},
    )
    send = Mock(
        return_value={
            "output": [
                {"type": "message", "content": [{"type": "output_text", "text": "yes"}]}
            ]
        }
    )
    monkeypatch.setattr(providers, "fetch", send)
    assert providers.browser(req, state)["text"] == "yes"
    assert send.call_args.args[2]["reasoning"] == {"effort": "low"}
    state.set("grant.browser-text.openai", False)
    with pytest.raises(ValueError):
        providers.browser(req, state)
