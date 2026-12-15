"""Bounded, declarative preference snapshots. There is no generic repository exporter."""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
import time
import uuid

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.exceptions import InvalidTag

from catalog import MODS
from providers import BUILTIN, CATALOG

SCOPES = {"appearance", "favorites", "models"}
DAY = 86400


def require(condition, message="Invalid device data."):
    if not condition:
        raise ValueError(message)


def identity(value):
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError, TypeError):
        raise ValueError("Invalid device identifier.") from None
    require(parsed.version == 4 and str(parsed) == value)
    return value


def encode(value):
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def decode(value, length=None):
    require(isinstance(value, str) and 0 < len(value) < 100_000 and re.fullmatch("[A-Za-z0-9_-]+", value))
    try:
        data = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (binascii.Error, ValueError):
        raise ValueError("Invalid encoding.") from None
    require(encode(data) == value and (length is None or len(data) == length))
    return data


def derive(key, identifier, purpose):
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=uuid.UUID(identity(identifier)).bytes,
                info=purpose.encode("ascii")).derive(decode(key, 32))


def route_proof(key, device, allow, route):
    fields = [device, ",".join(allow), route["kind"], route["url"], route["pair_id"],
              route["token"], str(route["expires_at"])]
    return encode(hmac.digest(derive(key, device, "mods/routes/v1"), "\n".join(fields).encode(), "sha256"))


def validate(data):
    require(type(data) is dict and 0 < len(data) <= 3 and data.keys() <= SCOPES,
            "Select only supported preference sections.")
    if "appearance" in data:
        require(data["appearance"] in ("system", "light", "dark"))
    if "favorites" in data:
        items = data["favorites"]
        require(type(items) is list and len(items) <= 100 and
                all(isinstance(i, str) and i in MODS for i in items) and len(set(items)) == len(items))
    if "models" in data:
        models = data["models"]
        require(type(models) is dict and models.keys() <= CATALOG["defaults"].keys())
        for task, alias in models.items():
            require(isinstance(alias, str) and alias in BUILTIN and task in BUILTIN[alias]["tasks"],
                    "Only built-in model choices can travel between devices.")
    return data


def select(state, scopes):
    require(set(scopes) <= SCOPES)
    result = {}
    if "appearance" in scopes:
        result["appearance"] = state.get("theme", "system")
    if "favorites" in scopes:
        result["favorites"] = state.get("favorites", [])
    if "models" in scopes:
        result["models"] = {task: state.get("ai.default." + task, alias)
                            for task, alias in CATALOG["defaults"].items()}
    return validate(result)


def associated(device, identifier, expires):
    return f"mods/preferences/v1\n{identity(device)}\n{identity(identifier)}\n{expires}".encode("ascii")


def encrypt(key, device, data, *, now=None, identifier=None):
    now = int(time.time()) if now is None else now
    identifier = identifier or str(uuid.uuid4())
    expires = now + DAY - 120
    cipher = AESGCM(derive(key, identifier, "mods/preferences/v1/payload"))
    clear = json.dumps({"created_at": now, "settings": validate(data)}, separators=(",", ":"), sort_keys=True).encode()
    ciphertext = cipher.encrypt(bytes(12), clear, associated(device, identifier, expires))
    require(len(ciphertext) <= 65536)
    return {"id": identifier, "version": 1, "expires_at": expires, "ciphertext": encode(ciphertext)}


def decrypt(key, device, envelope, *, now=None):
    now = int(time.time()) if now is None else now
    require(type(envelope) is dict and set(envelope) == {"version", "id", "expires_at", "ciphertext"})
    require(type(envelope["version"]) is int and envelope["version"] == 1)
    identifier = identity(envelope["id"])
    expires = envelope["expires_at"]
    require(type(expires) is int and now < expires <= now + DAY, "The settings snapshot is stale.")
    encrypted = decode(envelope["ciphertext"])
    require(len(encrypted) <= 65536)
    cipher = AESGCM(derive(key, identifier, "mods/preferences/v1/payload"))
    try:
        plain = cipher.decrypt(bytes(12), encrypted, associated(device, identifier, expires))
    except InvalidTag:
        raise ValueError("Settings authentication failed.") from None
    record = json.loads(plain)
    require(set(record) == {"created_at", "settings"} and type(record["created_at"]) is int and
            expires - DAY <= record["created_at"] <= min(expires, now + 120))
    validate(record["settings"])
    return record


def apply(state, device, record):
    data = validate(record["settings"])
    values = {}
    if "favorites" in data:
        values["favorites"] = data["favorites"]
    if "appearance" in data:
        values["theme"] = data["appearance"]
    for task, model in data.get("models", {}).items():
        values["ai.default." + task] = model
    watermark = "imported." + identity(device)
    with state.transaction() as conn:
        previous = conn.execute("SELECT value FROM preferences WHERE name=?", (watermark,)).fetchone()
        require(not previous or record["created_at"] > json.loads(previous[0]), "Already applied or superseded.")
        # Save only the affected, non-secret preferences. Never export the rest of the store.
        prior = {}
        for name in values:
            row = conn.execute("SELECT value FROM preferences WHERE name=?", (name,)).fetchone()
            prior[name] = json.loads(row[0]) if row else None
        values["previous." + device] = prior
        values[watermark] = record["created_at"]
        conn.executemany("INSERT OR REPLACE INTO preferences VALUES (?,?)",
                         [(key, json.dumps(value)) for key, value in values.items()])
    return sorted(data)


def check_receipt(key, identifier, status):
    state = status["state"]
    require(status["id"] == identifier)
    if state in ("expired", "canceled", "uploading", "queued"):
        return state
    require(state in ("received", "copied", "saved", "paste_requested", "failed", "outcome_unknown"))
    expected = hmac.new(derive(key, identifier, "remote-send/v1/result"),
                        (identifier + "\n" + state).encode(), hashlib.sha256)
    require(hmac.compare_digest(expected.digest(), decode(status.get("signature"), 32)),
            "The receiver receipt could not be verified.")
    return state
