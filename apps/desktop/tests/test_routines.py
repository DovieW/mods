from pathlib import Path
import json
import shutil
import sys
import uuid
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import personal
import routine_files as files
import routine_delivery
import routines
from state import State
from cryptography.hazmat.primitives.asymmetric import rsa


@pytest.fixture
def local(tmp_path, monkeypatch):
    root = tmp_path / "settings"
    for example in (files.SDK / "examples").glob("*.json"):
        dest = root / "routines" / json.loads(example.read_bytes())["platform"]
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(example, dest)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(personal, "ROOT", root)
    monkeypatch.setattr(files, "publisher", lambda create: key)
    return State(tmp_path / "state"), root


def test_signed_last_good_and_explicit_approval(local):
    state, root = local
    pin = files.generate(root)
    assert files.activate(state, root)["status"] == "trust-needed"
    assert not state.get(files.MANAGED)
    files.activate(state, root, pin)
    existing = state.get(files.MANAGED)
    assert set(existing["bundles"]) == set(files.sdk.PLATFORMS)
    assert list(files.active(state, "browser")) == ["desk"]
    assert files.activate(state, root)["status"] == "current"
    assert files.generate(root) == pin
    assert files.activate(state, root)["revision"] > existing["revision"]
    saved = state.get(files.MANAGED)
    for platform, value in existing["bundles"].items():
        (root / files.PUBLISHED / (platform + ".json")).write_text(value)
    with pytest.raises(ValueError):
        files.activate(state, root)
    assert saved == state.get(files.MANAGED)
    (root / files.PUBLISHED / "desktop.json").write_text("{}")
    assert routines.status(state)["status"] == "invalid"
    assert "clipboard" in routines.library(state)


def test_cli_local_only_and_private_history(local):
    state, root = local
    def cmd(name, *args):
        return routines.command("routines " + name, list(args), state)
    check = cmd("validate")
    assert check["valid"] and check["platforms"]["android"] == 2
    assert cmd("preview", "connect-earbuds")["steps"][1]["availability"] == "other-app"
    with pytest.raises(ValueError):
        cmd("run", "connect-earbuds", "--platform", "android")
    saved = cmd("add", "Testing", "kol.status")
    key = saved["id"]
    cmd("disable", key)
    with pytest.raises(ValueError):
        cmd("run", key)
    cmd("enable", key)
    with patch("routines.shutil.which", return_value=None):
        for _ in range(2):
            assert cmd("run", key)["code"] == "ok"
    history = cmd("history")
    assert len(history) == 2 and set(history[0]["steps"][0]) == {"action", "ms", "code"}
    assert "Testing" not in json.dumps(history)
    cmd("remove", key)
    assert key not in routines.library(state)
    bad = root / "routines/desktop/clipboard.json"
    bad.write_text('{"version":1, "id":"clipboard", "platform":"desktop","name":"A","steps":[{"action":"exec"}]}')
    with pytest.raises(ValueError):
        cmd("validate")


def test_authorization_and_revocation_are_independent(local):
    state, root = local
    pin = files.generate(root)
    files.activate(state, root, pin)
    from portable import encode
    profile = str(uuid.uuid4())
    state.set("browser.clients", {profile: {"name": "Test", "scopes": ["favorites"]}})
    key = encode(bytes(range(32)))
    with pytest.raises(ValueError):
        routine_delivery.browser_envelope(state, profile, key)
    routine_delivery.change_access(state, profile, True)
    assert "ciphertext" in routine_delivery.browser_envelope(state, profile, key)
    routine_delivery.change_access(state, profile, False)
    with pytest.raises(ValueError):
        routine_delivery.browser_envelope(state, profile, key)
    assert state.get("browser.clients")[profile]["scopes"] == ["favorites"]


def test_transport_never_replaces_portable_settings(local):
    state, root = local
    files.activate(state, root, files.generate(root))
    from portable import encode
    key = encode(bytes(range(32)))
    pair, device = str(uuid.uuid4()), str(uuid.uuid4())
    config = dict(listen="127.0.0.1:12345", receiver={"token": key}, keys={pair: key}, trust={pair:{
        "device_id":device, "route":"direct", "allow":["preferences"], "name":"Fixture"}})
    calls = []
    def request(_route, method, url, body, receiver):
        assert receiver
        calls.append((method,url))
        return {"id":body["id"]} if body else {"ok": True}
    with patch("delivery.receiver",return_value=config), patch("routes.request", side_effect=request):
        assert routine_delivery.send_approved(state)["delivered"] == []
        routine_delivery.change_access(state, device, True)
        routine_delivery.change_access(state, device, False)
        routine_delivery.change_access(state, device, True)
        assert routines.command("routines disconnect", [], state) == {"status": "disconnected", "unavailable": []}
        assert not state.get(files.MANAGED)
    assert calls == [(op, f"/v1/pairs/{pair}/routines") for op in ("PUT", "DELETE")] * 2
    assert not state.get(routine_delivery.ACCESS)

def test_obsidian_explicit_delivery_does_not_clobber_a_vault(local, tmp_path):
    state, root = local
    files.activate(state, root, files.generate(root))
    vault = tmp_path / "Vault"
    plugin = vault / ".obsidian/plugins/obsidian-mods"
    plugin.mkdir(parents=True)
    with pytest.raises(ValueError):
        routine_delivery.vault_access(state, str(vault), True)
    (plugin / "manifest.json").write_text('{"id":"obsidian-mods"}')
    target = plugin / "device/routines.json"
    assert not target.exists()
    assert routine_delivery.vault_access(state, str(vault), True)["shared"]
    old = target.read_bytes()
    assert old.decode() == routine_delivery.bundle(state, "obsidian")
    files.activate(state, root, files.generate(root))
    assert "obsidian" in routine_delivery.send_approved(state)["delivered"]
    assert old != target.read_bytes()
    target.write_text("user data")
    assert "obsidian" in routine_delivery.send_approved(state)["unavailable"]
    assert target.read_text() == "user data"
    routine_delivery.vault_access(state, str(vault), False)
    assert not routine_delivery.send_approved(state)["unavailable"]
    assert not state.get(routine_delivery.VAULTS)


def test_activation_preserves_local_commands_on_conflict(local):
    state, root = local
    pin = files.generate(root)
    files.activate(state, root, pin)
    old = state.get(files.MANAGED)
    item = routines.command("routines add", ["Keep", "kol.status"], state)
    (root / "routines/desktop" / (item["id"] + ".json")).write_text(json.dumps(item))
    files.generate(root)
    with pytest.raises(ValueError):
        files.activate(state, root)
    assert state.get(files.MANAGED) == old
    assert item["id"] in routines.library(state)
