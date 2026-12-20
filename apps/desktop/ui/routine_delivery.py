"""Deliver signed configuration only. No trigger, grant or job is accepted from a peer."""
from __future__ import annotations

import time
import uuid

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from portable import DAY, encode, derive, require, identity
from routine_files import MANAGED, active
import routes

ACCESS = "routines.sharing"


def encrypt(key, device, contents, *, now=None, identifier=None):
    identifier = identifier or str(uuid.uuid4())
    expires = (int(time.time()) if now is None else now) + DAY - 120
    cipher = AESGCM(derive(key, identifier, "mods/routines/v1/payload"))
    aad = f"mods/routines/v1\n{identity(device)}\n{identity(identifier)}\n{expires}".encode("ascii")
    # A fresh random envelope ID gives each delivery a new derived key.
    ciphertext = cipher.encrypt(bytes(12), contents.encode("utf8"), aad)
    require(len(ciphertext) <= 65536, "Routine publication exceeds the delivery limit.")
    return {"id": identifier, "version": 1, "expires_at": expires, "ciphertext": encode(ciphertext)}


def bundle(state, platform):
    require(state.enabled("routines"), "Enable Routines first.")
    if platform != "obsidian":
        require(state.enabled("remote-send"), "Enable Remote Send first.")
    batch = state.get(MANAGED, {})
    require(bool(batch), "Publish routines or approve the publisher first.")
    from action_bundle import verify
    contents = batch["bundles"][platform]
    require(verify(contents, platform, batch["publisher"])["revision"] == batch["revision"])
    return contents


def browser_envelope(state, device, key):
    require(state.get(ACCESS, {}).get(device) == "browser", "Approve routine access for this browser.")
    return encrypt(key, device, bundle(state, "browser"))


def phone(state, device, revoke=False):
    from delivery import receiver
    config = receiver(state)
    entries = {k: grant for k, grant in config.get("trust", {}).items()
               if grant["device_id"] == device and "preferences" in grant["allow"] and k in config["keys"]}
    require(entries, "Pair the device with preferences access before sharing routines.")
    mode = "DELETE" if revoke else "PUT"
    contents = None if revoke else bundle(state, "android")
    pending, sent = [], []
    for pair, grant in entries.items():
        if not revoke and state.get(ACCESS, {}).get(device) != "android":
            break
        if grant["route"] == "direct":
            route = {"url": "http://" + config["listen"], "token": config["receiver"]["token"]}
        else:
            auth = config.get("relay_receiver") or config["receiver"]
            route = {"url": config["relay_url"], "token": auth["token"]}
        envelope = None if revoke else encrypt(config["keys"][pair], device, contents)
        try:
            reply = routes.request(route, mode, "/v1/pairs/" + identity(pair) + "/routines", envelope, receiver=True)
            require(reply.get("ok") is True if revoke else reply.get("id") == envelope["id"])
        except (routes.Offline, routes.Refused):
            pending.append(grant["route"])
        else:
            sent.append(grant["route"])
    return {"device": device, "shared": not revoke, "sent": sent, "unavailable": pending}


def forget(state, device):
    allowed = state.get(ACCESS, {})
    if allowed.pop(device, None):
        state.set(ACCESS, allowed)


def disconnect(state):
    import json
    # Stop future reads immediately, even when a route is offline.
    with state.transaction() as db:
        row = db.execute("SELECT value FROM preferences WHERE name=?", (ACCESS,)).fetchone()
        approved = json.loads(row[0]) if row else {}
        db.execute("DELETE FROM preferences WHERE name IN (?,?,?)", (MANAGED, ACCESS, VAULTS))
    pending = []
    for device, platform in approved.items():
        if platform != "android":
            continue
        try:
            if phone(state, device, revoke=True)["unavailable"]:
                pending.append(device)
        except (OSError, ValueError):
            pending.append(device)
    return {"status": "disconnected", "unavailable": pending}


def change_access(state, device, share):
    from delivery import inventory
    identity(device)
    allowed = state.get(ACCESS, {})
    if not share:
        forget(state, device)
        if allowed.get(device) == "android":
            return phone(state, device, revoke=True)
        return {"device": device, "shared": False}
    devices = inventory(state)
    if device in devices["browser"]:
        platform = "browser"
    else:
        require("preferences" in devices["receiving"].get(device, {}).get("allow", []),
                "Choose a paired device with preferences access.")
        platform = "android"
    bundle(state, platform)
    allowed[device] = platform
    state.set(ACCESS, allowed)
    return phone(state, device) if platform == "android" else {"device": device, "shared": True}


def send_approved(state):
    sent, pending = [], []
    for device, platform in state.get(ACCESS, {}).items():
        if platform != "android":
            continue
        try:
            result = phone(state, device)
            if result["unavailable"]:
                pending.append(device)
            if result["sent"]:
                sent.append(device)
        except (OSError, ValueError):
            pending.append(device)
    for folder, identity in state.get(VAULTS, {}).items():
        try:
            write_vault(state, folder, identity)
            sent.append("obsidian")
        except (OSError, ValueError):
            pending.append("obsidian")
    return {"delivered": sent, "unavailable": pending}

# Vault delivery is local, opt-in per installation, and never invokes the plugin.
VAULTS = "routines.obsidian"


def vault_inbox(folder):
    from pathlib import Path
    from action_bundle import load
    root = Path(folder).expanduser().absolute()
    plugin = root / ".obsidian/plugins/obsidian-mods"
    manifest = plugin / "manifest.json"
    require(root.is_dir() and manifest.is_file() and manifest == manifest.resolve()
            and manifest.stat().st_size <= 16384, "Choose a local vault with Obsidian Mods installed.")
    meta = load(manifest.read_bytes())
    require(isinstance(meta, dict) and meta.get("id") == "obsidian-mods", "Check the Obsidian Mods installation.")
    inbox = plugin / "device/routines.json"
    require(inbox.resolve() == inbox and not inbox.is_symlink(), "Use a local device directory without links.")
    stat = root.stat()
    return str(root), [stat.st_dev, stat.st_ino], inbox


def write_vault(state, folder, expected):
    import os
    import tempfile
    from action_bundle import verify, MAX_FILE
    root, identity, inbox = vault_inbox(folder)
    require(identity == expected and state.get(VAULTS, {}).get(root) == expected,
            "Vault installation changed. Review access first.")
    contents = bundle(state, "obsidian")
    batch = verify(contents, "obsidian")
    previous = None
    if inbox.exists():
        require(inbox.is_file() and inbox.stat().st_size <= MAX_FILE, "Review the Obsidian delivery file.")
        previous = inbox.read_bytes()
        old = verify(previous, "obsidian", batch["publisher"])
        if old == batch:
            return
        require(old["revision"] < batch["revision"], "Vault has a different revision.")
    inbox.parent.mkdir(mode=0o700, exist_ok=True)
    temp = tempfile.NamedTemporaryFile(mode="wb", dir=inbox.parent, delete=False)
    try:
        with temp:
            temp.write(contents.encode("utf-8"))
            temp.flush()
            os.fsync(temp.fileno())
        require(state.get(VAULTS, {}).get(root) == identity and inbox == inbox.resolve()
                and (inbox.read_bytes() if inbox.exists() else None) == previous, "Vault changed. Retry delivery.")
        os.replace(temp.name, inbox)
    finally:
        if os.path.exists(temp.name):
            os.unlink(temp.name)


def vault_access(state, folder, share):
    from pathlib import Path
    known = state.get(VAULTS, {})
    if not share:
        known.pop(str(Path(folder).expanduser().absolute()), None)
        state.set(VAULTS, known)
        return {"shared": False}
    root, identity, _ = vault_inbox(folder)
    bundle(state, "obsidian")
    known[root] = identity
    state.set(VAULTS, known)
    try:
        write_vault(state, root, identity)
    except Exception:
        known.pop(root, None)
        state.set(VAULTS, known)
        raise
    return {"shared": True, "next": "In Obsidian Mods, open Routines and review local delivery."}
