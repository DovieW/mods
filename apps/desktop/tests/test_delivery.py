from __future__ import annotations

import hashlib
import hmac
import io
import json
from pathlib import Path
import sys
import time
import uuid

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import outbox
import portable
import routes
from state import State

DEVICE = "2fd36c1a-2e31-4822-add4-9ea735f2906c"
SECOND = "837052eb-4e82-4ac2-8a64-2925bc433031"
KEY = portable.encode(bytes(range(32)))
SESSION = "01049b37-d207-460d-a942-02a68df19fd2"
ALLOW = ["clipboard", "file", "paste", "preferences"]


def sample(kind, pair):
    return {"kind": kind, "pair_id": pair, "url": f"https://{kind}.example.ts.net",
            "token": portable.encode(bytes(reversed(range(32))))}


@pytest.fixture
def setup(tmp_path, monkeypatch):
    state = State(tmp_path / "profile")
    private = {"device_id": DEVICE, "key": KEY, "routes": {
        "direct": sample("direct", DEVICE), "relay": sample("relay", SECOND)}, "offered": ALLOW}
    monkeypatch.setattr(routes, "private_device", lambda device: private)
    state.set("devices", {DEVICE: {"name": "Test device", "routes": ["direct", "relay"], "mode": "auto",
                                   "route": "auto", "allow": ALLOW}})
    return state, private


def test_portable_snapshot_replay_expiry_and_tampering(setup):
    state, _ = setup
    state.set("grant.browser-text.openai", True)
    prefs = portable.select(state, portable.SCOPES)
    assert "grant" not in json.dumps(prefs)
    envelope = portable.encrypt(KEY, DEVICE, prefs, now=1000)
    result = portable.decrypt(KEY, DEVICE, envelope, now=1001)
    assert result["settings"] == prefs
    portable.apply(state, DEVICE, result)
    assert state.get("grant.browser-text.openai")
    with pytest.raises(ValueError):
        portable.apply(state, DEVICE, result)
    with pytest.raises(ValueError):
        portable.decrypt(KEY, DEVICE, envelope, now=90000)
    with pytest.raises(ValueError):
        portable.decrypt(KEY, SECOND, envelope, now=1001)
    with pytest.raises(ValueError):
        portable.decrypt(KEY, DEVICE, dict(envelope, expires_at=1210), now=1001)
    for bad in ({"grant": True}, {"models": {"general": "custom"}}, {"favorites": ["token"]}, {"password": "x"}):
        with pytest.raises(ValueError):
            portable.encrypt(KEY, DEVICE, bad)


def test_link_never_accepts_friendly_name_or_another_key(setup):
    _, private = setup
    original = {**private, "routes": {"direct": private["routes"]["direct"]}}
    route = {**private["routes"]["relay"], "expires_at": int(time.time()) + 240}
    route["proof"] = portable.route_proof(KEY, DEVICE, ALLOW, route)
    bundle = {"version": 2, "device_id": DEVICE, "allow": ALLOW, "routes": [route]}
    def check(data):
        return routes.verify_invitation(portable.encode(json.dumps(data).encode()), original)
    assert check(bundle) == private
    for bad in (dict(bundle, key=KEY), dict(bundle, device_id=SECOND), dict(bundle, allow=["paste"]),
                dict(bundle, routes=[dict(route, url="https://impostor.example.ts.net")])):
        with pytest.raises(ValueError):
            check(bad)


def test_access_credentials_are_origin_bound(monkeypatch):
    def read(key):
        assert key == routes.vault.binding("relay-access", routes.WORK)
        return '{"client_id":"test","client_secret":"fixture"}'
    monkeypatch.setattr(routes.vault, "read", read)
    assert len(routes.service_headers(routes.WORK)) == 2
    assert routes.service_headers(routes.WORK + ".invalid") == {}
    assert "Authorization" not in routes.service_headers(routes.WORK)
    for name in ["https://short", "https://host.example/api", "http://host.example", "https://user@host.example"]:
        with pytest.raises(ValueError):
            routes.origin(name)


def test_route_fallback_is_identical_before_commit(setup, monkeypatch):
    state, _ = setup
    bodies = {}
    chunks = {}
    def remote(route, method, path, body=None):
        kind = route["kind"]
        if path.endswith("capabilities"):
            return {"online": True}
        if path.endswith("transfers"):
            bodies[kind] = dict(body)
            return {**body, "parts": [], "pair_id": route["pair_id"], "state": "uploading"}
        if path.endswith("complete"):
            assert kind == "relay"
            return {**bodies[kind], "parts": [1], "pair_id": route["pair_id"], "state": "queued"}
        chunks[kind] = body
        if kind == "direct":
            raise routes.Offline()
        return {}
    monkeypatch.setattr(outbox, "request", remote)
    identifier = outbox.stage(state, DEVICE, "copy", io.BytesIO(b"confidential fixture"), kind="text",
                              name="text.txt", mime="text/plain")
    result = outbox.transfer(state, identifier)
    assert result["route"] == "relay" and result["state"] == "queued"
    assert bodies["direct"] == bodies["relay"]
    assert chunks["direct"] == chunks["relay"] and b"confidential" not in chunks["relay"]
    assert b"confidential" not in (outbox.source_path(state.root, identifier) / "record.json").read_bytes()


def test_ambiguous_paste_never_sent_twice(setup, monkeypatch):
    state, _ = setup
    requests, record = [], {}
    def remote(route, method, path, body=None):
        requests.append((route["kind"], method, path))
        assert route["kind"] == "direct"
        if path.endswith("capabilities"):
            return {"online": True, "session": SESSION}
        if path.endswith("transfers"):
            record.update(body)
            return {**body, "pair_id": DEVICE, "state": "uploading", "parts": []}
        if path.endswith("complete"):
            raise routes.Offline()
        if method == "GET":
            key = portable.derive(KEY, record["id"], "remote-send/v1/result")
            mac = hmac.new(key, (record["id"] + "\noutcome_unknown").encode(), hashlib.sha256)
            return {**record, "pair_id": DEVICE, "state": "outcome_unknown", "signature": portable.encode(mac.digest())}
        return {}
    monkeypatch.setattr(outbox, "request", remote)
    identifier = outbox.stage(state, DEVICE, "paste", io.BytesIO(b"fixture"), kind="text",
                              name="text.txt", mime="text/plain", session=SESSION)
    assert outbox.transfer(state, identifier)["state"] == "unconfirmed"
    before = len(requests)
    assert outbox.transfer(state, identifier)["state"] == "outcome_unknown"
    assert len(requests) == before + 1 and requests[-1][1] == "GET"
    outbox.transfer(state, identifier)
    assert len(requests) == before + 1


def test_revoke_local_first_even_when_disconnected(setup, monkeypatch):
    state, _ = setup
    retry = {}
    def unreachable(route, *_):
        with pytest.raises(ValueError):
            routes.available(state, DEVICE, "paste")
        raise routes.Offline()
    monkeypatch.setattr(routes, "request", unreachable)
    monkeypatch.setattr(routes.vault, "store", lambda name, value: retry.update(json.loads(value)))
    assert routes.revoke(state, DEVICE)["pending"] == ["direct", "relay"]
    assert "key" not in retry
    with pytest.raises(ValueError):
        routes.available(state, DEVICE, "clipboard")


def test_invalid_receipt_and_insufficient_grant(setup):
    state, _ = setup
    devices = state.get("devices")
    devices[DEVICE]["allow"] = ["clipboard"]
    state.set("devices", devices)
    with pytest.raises(ValueError):
        routes.available(state, DEVICE, "paste")
    with pytest.raises(ValueError):
        portable.check_receipt(KEY, SECOND, {"id": SECOND, "state": "copied", "signature": KEY})


def test_shared_vector():
    from catalog import SHARED
    vector = json.loads((SHARED / "test-fixtures/portable-v1.json").read_text())
    vector["route"]["token"] = portable.encode(bytes(reversed(range(32))))
    assert portable.route_proof(KEY, DEVICE, ALLOW, vector["route"]) == vector["route"]["proof"]
    assert portable.decrypt(KEY, DEVICE, vector["envelope"], now=vector["clock"])["settings"] == vector["preferences"]


def test_browser_preference_grant_is_scoped_to_a_profile(setup):
    import delivery
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    state, _ = setup
    key = ec.generate_private_key(ec.SECP256R1())
    client = portable.encode(key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))
    request = {"action": "mods-device-status", "protocol": 1, "public_key": client}
    reply = delivery.browser_request(request, state)
    assert not reply["scopes"]
    device = reply["device_id"]
    request["action"] = "mods-preferences"
    with pytest.raises(ValueError):
        delivery.browser_request(request, state)
    delivery.browser_client(state, device, "Fixture", ["appearance"])
    result = delivery.browser_request(request, state)
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), portable.decode(result["public_key"]))
    secret = key.exchange(ec.ECDH(), peer)
    shared = portable.derive(portable.encode(secret), device, "mods/browser/v1")
    assert portable.decrypt(portable.encode(shared), device, result["envelope"])["settings"] == {"appearance": "system"}
    delivery.revoke(state, device)
    with pytest.raises(ValueError):
        delivery.browser_request(request, state)


def test_device_window_selection(tmp_path, qapp):
    from device_window import Devices
    state = State(tmp_path / "data")
    state.set("devices", {DEVICE: {"name":"Fixture","routes":["direct"],"allow":["clipboard"]}})
    dialog = Devices(None, state, "send clipboard")
    assert dialog.selected_id == DEVICE
    assert dialog.copy.isEnabled() and not dialog.paste.isEnabled()
    assert not dialog.file.isEnabled() and not dialog.publish.isEnabled()
    dialog.close()


def test_home_approval_requires_receiving_paste_and_preserves_rules(tmp_path, qapp, monkeypatch):
    import delivery
    from device_window import HomeDictation
    from catalog import search
    assert "remote-send" in [mod["id"] for mod in search("Home dictation")]
    state = State(tmp_path / "data")
    rows = {"receiving": {DEVICE: {"name": "Phone", "allow": ["paste"]}},
            "sending": {}, "browser": {}, "recent": []}
    monkeypatch.setattr(delivery, "inventory", lambda _: rows)
    dialog = HomeDictation(None, state)
    assert not dialog.phones[DEVICE].isChecked() and dialog.phones[DEVICE].isEnabled()
    dialog.phones[DEVICE].setChecked(True)
    dialog.rules.setPlainText("Chrome paste\nterminal block")
    dialog.save_home()
    saved = state.get("home.dictation")
    assert saved["phones"] == [DEVICE] and saved["apps"] == {"chrome": "paste", "terminal": "block"}
    dialog.rules.setPlainText("chrome typo")
    dialog.save_home()
    assert state.get("home.dictation") == saved
    rows["receiving"][DEVICE]["allow"] = ["clipboard"]
    dialog.rules.setPlainText("chrome paste")
    dialog.save_home()
    assert not state.get("home.dictation")["phones"]
    dialog.close()
    dialog = HomeDictation(None, state)
    assert not dialog.phones
    dialog.close()


@pytest.mark.parametrize("method", ["button", "escape", "title"])
def test_device_dialog_closes(tmp_path, qapp, method):
    from device_window import Devices
    from PySide6.QtCore import Qt
    from PySide6.QtTest import QTest
    dialog = Devices(None, State(tmp_path / "profile"), "devices list")
    dialog.show()
    assert dialog.isVisible()
    if method == "button":
        dialog.close_button.click()
    elif method == "escape":
        QTest.keyClick(dialog, Qt.Key.Key_Escape)
    else:
        dialog.close()
    assert not dialog.isVisible()


def test_work_receiver_enrollment_and_phone_address(tmp_path, monkeypatch, qapp):
    import delivery
    from device_window import Devices
    from subprocess import CompletedProcess
    state = State(tmp_path / "profile")
    calls = []

    def run(args, **kwargs):
        calls.append((args, kwargs))
        return CompletedProcess(args, 0, "fixture", "")

    monkeypatch.setattr(delivery.subprocess, "run", run)
    token = "x" * 43
    delivery.enroll_work(state, token)
    args, kwargs = calls.pop()
    assert args[1:4] == ["remote", "enroll", routes.WORK]
    assert token not in args and kwargs["input"] == token
    monkeypatch.setattr(delivery, "receiver", lambda _: {"relay_url": routes.WORK})
    with pytest.raises(ValueError):
        delivery.enroll_work(state, token)
    dialog = Devices(None, state, "devices invite")
    assert not dialog.personal.isHidden() and dialog.work.isHidden()
    assert not dialog.enroll_button.isEnabled()
    with pytest.raises(ValueError):
        delivery.invite("Phone", ["paste"], personal_relay=routes.WORK)
    assert not calls
    url = "https://relay.example.ts.net:10000"
    delivery.invite("Phone", ["paste"], personal_relay=url)
    assert calls.pop()[0][-2:] == ["--personal-relay", url]
    dialog.close()


def test_phone_session_binding_is_separate(tmp_path, qapp, monkeypatch):
    from device_window import HomeDictation
    state = State(tmp_path / "profile")
    monkeypatch.setattr("delivery.inventory", lambda _: {"receiving": {}})
    dialog = HomeDictation(None, state)
    dialog.binding.setText("Laptop")
    dialog.phone_binding.setText("LAPTOP")
    dialog.save_home()
    assert not state.get("home.dictation", {})
    dialog.phone_binding.setText("Phone")
    dialog.save_home()
    dialog.close()
    restored = HomeDictation(None, state)
    assert restored.binding.text() == "Laptop"
    assert restored.phone_binding.text() == "Phone"
    restored.close()
