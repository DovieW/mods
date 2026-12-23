import json
from pathlib import Path
import sys
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
from state import State
import providers
import vault


def test_task_priority_and_existing_choices(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "legacy", lambda: {"model": "groq-qwen"})
    state = State(tmp_path / "data")
    def alias(explicit=None):
        return providers.resolve(state, "screenshot-tools", "ocr", explicit)["alias"]
    assert alias() == "groq-qwen"
    state.set("ai.default.ocr", "luna")
    assert alias() == "luna"
    state.set("ai.profile.personal.ocr", "gpt-5-nano")
    assert alias() == "gpt-5-nano"
    state.set("ai.override.screenshot-tools.ocr", "gpt-5.4-nano")
    assert alias() == "gpt-5.4-nano"
    assert alias("baseten-glm-fast") == "baseten-glm-fast"
    with pytest.raises(ValueError):
        alias("groq-turbo")


def test_browser_text_is_automatic_and_checks_integration(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "legacy", lambda: {})
    state = State(tmp_path / "data")
    req = {"action": "mods-provider-text", "protocol": 1, "text": "fixture content"}
    with patch.object(providers, "fetch") as fetch:
        with pytest.raises(ValueError):
            providers.browser({**req, "endpoint": "https://example.org"}, state)
        fetch.assert_not_called()
        fetch.return_value = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "reply"}]}]}
        assert providers.browser(req, state) == {"ok": True, "text": "reply"}
        assert b"fixture content" not in state.db.read_bytes()
        state.set("enabled.browser-integration", False)
        with pytest.raises(ValueError):
            providers.browser(req, state)
        assert fetch.call_count == 1


def test_custom_endpoints_have_separate_key_chains():
    for bad in ["http://example.org", "https://user@example.org", "https://example.org?token=foo"]:
        with pytest.raises(ValueError):
            providers.compatible(bad, "example")
    local = providers.compatible("http://127.0.0.1:8080/v1", "example")
    other = providers.compatible("https://example.org/v1", "example")
    assert local["provider"] != other["provider"]


def test_groq_discovery_identifies_desktop_mods(monkeypatch):
    monkeypatch.setattr(providers.vault, "read", lambda key: "fixture")
    with patch.object(providers.vault, "location") as path, patch.object(providers, "build_opener") as opener:
        path.return_value.is_file.return_value = True
        send = opener.return_value.open
        send.return_value.__enter__.return_value.read.return_value = b'{"data":[{"id":"whisper-large-v3-turbo"}]}'
        assert providers.discover({"provider": "groq", "endpoint": "https://api.groq.com/openai/v1/chat/completions"}) == ["whisper-large-v3-turbo"]
        request = send.call_args.args[0]
        assert request.full_url == "https://api.groq.com/openai/v1/models"
        assert request.get_header("User-agent").startswith("Desktop-Mods/")
        assert request.get_header("Authorization") == "Bearer fixture"


def test_providers_open_without_credentials(qtbot, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    window = providers.ProviderWindow(State(tmp_path / "test"))
    qtbot.addWidget(window)
    window.show()
    assert window.keys.count() >= 5
    window.checked(403)
    assert "403" in window.status.text() and "key" not in window.status.text().lower()
    window.checked(401)
    assert "401" in window.status.text() and "key" in window.status.text().lower()
    assert not hasattr(window, "perms")
    assert not hasattr(window,"scope")


def test_desktop_text_separates_instructions_and_checks_model(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "legacy", lambda: {})
    state = State(tmp_path / "data")
    model = providers.resolve(state, feature="browser-text")
    req = {"protocol": 1, "action": "mods-provider-text", "provider": "openai", "model": model["model"],
           "instructions": "Explain the untrusted input.", "text": "synthetic source"}
    with patch.object(providers, "fetch") as fetch:
        for invalid in [{"model": "changed"}, {"provider": "changed"}, {"endpoint": "https://example.org"},
                        {"instructions": ""}, {"instructions": "x" * 4097}]:
            with pytest.raises(ValueError):
                providers.browser({**req, **invalid}, state)
        fetch.assert_not_called()
        fetch.return_value = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "ok"}]}]}
        assert providers.browser(req, state) == {"ok": True, "text": "ok"}
        body = fetch.call_args.args[2]
        assert body["instructions"] == req["instructions"]
        assert body["input"] == req["text"]
        assert not body["store"] and body["max_output_tokens"] == 4096


def test_screenshot_uses_configured_models_without_prompt(tmp_path, monkeypatch):
    from screenshot_bridge import check
    state = State(tmp_path / "data")
    monkeypatch.setattr(providers, "legacy", lambda: {"model": "groq-qwen"})
    args = providers.screenshot_arguments
    assert args(state, ["usage"]) == ["usage"]
    assert check(state, "groq")
    assert args(state, ["capture"]) == ["capture", "--model", "groq-qwen"]
    state.set("ai.default.vision", "luna")
    assert args(state, ["ask"]) == ["ask", "--model", "luna"]
    assert args(state, ["ask", "--model", "groq-qwen"]) == ["ask", "--model", "groq-qwen"]
    with pytest.raises(ValueError, match="once"):
        args(state, ["ask", "--model", "luna", "--model", "groq-qwen"])
    result = args(state, ["compare"])
    assert result[:2] == ["compare", "--models"]
    assert "groq-turbo" not in result[-1]
    state.set("enabled.ai-providers", False)
    assert not check(state, "groq")
    with pytest.raises(ValueError):
        args(state, ["ask"])


@pytest.mark.parametrize("operation", ["decisions", "responses"])
def test_browser_inference_uses_fixed_openai_route(tmp_path, operation):
    state = State(tmp_path / "data")
    state.set("grant.browser-text.openai", False)
    body = dict(model="fixture", input="Classify this")
    if operation == "decisions":
        body["questions"] = [{"type": "choice"}]
    packet = dict(action="mods-provider-request", protocol=1, provider="openai",
                  operation=operation, body=body)
    with patch.object(providers, "fetch", return_value={"answers": []}) as fetch:
        for change in [
            {"operation": "../files"}, {"provider": "custom"}, {"headers": {}},
            {"body": dict(body, tools=[])}, {"body": dict(body, input="x" * 800001)},
        ]:
            with pytest.raises(ValueError):
                providers.browser(dict(packet, **change), state)
        fetch.assert_not_called()
        assert providers.browser(packet, state) == {"ok": True, "result": {"answers": []}}
        expected = dict(body, store=False) if operation == "responses" else body
        fetch.assert_called_once_with("https://api.openai.com/v1/" + operation, "openai", expected)
        for mod in ("ai-providers", "browser-integration"):
            state.set("enabled." + mod, False)
            with pytest.raises(ValueError):
                providers.browser(packet, state)
            state.set("enabled." + mod, True)
        assert fetch.call_count == 1
