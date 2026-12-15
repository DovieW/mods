"""Durable ciphertext before the first network mutation. No automatic replay of an uncertain commit."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
import uuid

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from portable import check_receipt, derive, encode, identity, require
from routes import Offline, Refused, available, request
from state import private

CHUNK = 4 << 20
FINAL = {"copied", "saved", "failed", "expired", "paste_requested", "canceled", "outcome_unknown"}
CAPABILITY = {"copy": "clipboard", "paste": "paste", "save": "file"}


def write(folder, data):
    with tempfile.NamedTemporaryFile(dir=folder, mode="w", delete=False) as stream:
        json.dump(data, stream)
        stream.flush()
        os.fsync(stream.fileno())
    Path(stream.name).replace(folder / "record.json")


def source_path(root, identifier):
    return root / "outbox" / identity(identifier)


def capabilities(state, device):
    for route in available(state, device)[1]:
        try:
            result = request(route, "GET", "/v1/capabilities")
            if result.get("online") is True or route["kind"] == "relay":
                require(isinstance(result["folders"], list) and len(result["folders"]) <= 32)
                return {key: result.get(key) for key in ("online", "session", "folders", "can_queue", "paste_controls")} | {
                    "route": route["kind"]}
        except Offline:
            continue
    raise ValueError("Device is unreachable. Check the selected routes.")


def stage(state, device, action, stream, *, kind, name, mime, folder=None, session=None):
    require(action in CAPABILITY and kind in ("text", "image", "file"))
    key, _ = available(state, device, CAPABILITY[action])
    if kind == "file":
        available(state, device, "file")
    require(isinstance(name, str) and 0 < len(name.encode()) <= 240 and name not in (".", "..") and
            name.isprintable() and not re.search(r'[<>:"/\\|?*]', name), "Choose a portable filename.")
    if action == "save":
        require(isinstance(folder, str) and folder.isprintable() and 0 < len(folder) <= 100 and
                not re.search(r"[/\\:]", folder), "Select a destination folder alias.")
    else:
        require(folder is None)
    require((action == "paste") == (session is not None))
    if session is not None:
        identity(session)
    identifier = str(uuid.uuid4())
    cipher = AESGCM(derive(key, identifier, "remote-send/v1/payload"))
    root = private(private(state.root) / "outbox")
    with tempfile.TemporaryDirectory(dir=root) as temporary:
        stage_dir = Path(temporary) / identifier
        stage_dir.mkdir(mode=0o700)
        digest = hashlib.sha256()
        size = count = 0
        while block := stream.read(CHUNK):
            count += 1
            size += len(block)
            require(size <= 1 << 30, "The transfer exceeds 1 GiB.")
            digest.update(block)
            (stage_dir / str(count)).write_bytes(cipher.encrypt(count.to_bytes(12, "big"), block, None))
        require(size > 0, "Select nonempty content.")
        manifest = {"id": identifier, "action": action, "folder": folder,
                    "items": [{"name": name, "kind": kind, "mime": mime, "bytes": size, "sha256": digest.hexdigest()}]}
        if session:
            manifest["paste_session"] = session
        create = {"id": identifier, "action": action, "bytes": size, "paste_session": session,
                  "manifest": encode(cipher.encrypt(bytes(12), json.dumps(manifest).encode(), None))}
        write(stage_dir, {"device": device, "request": create, "parts": count, "state": "ready",
                          "created": int(time.time()), "committed": None})
        stage_dir.rename(root / identifier)
    return identifier


@contextmanager
def locked(path):
    require(path.is_dir() and not path.is_symlink(), "Transfer is unavailable.")
    with (path / "lock").open("a") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def report(folder, saved, value):
    saved["state"] = value
    write(folder, saved)
    if value in FINAL:
        for index in range(1, saved["parts"] + 1):
            (folder / str(index)).unlink(missing_ok=True)
    return {"id": saved["request"]["id"], "device": saved["device"], "state": value, "route": saved["committed"]}


def validate_status(key, route, saved, received):
    original = saved["request"]
    require(all(received.get(k) == v for k, v in original.items()) and received.get("pair_id") == route["pair_id"],
            "The response does not belong to this transfer.")
    return check_receipt(key, original["id"], received)


def transfer(state, identifier, *, status_only=False):
    folder = source_path(state.root, identifier)
    with locked(folder):
        saved = json.loads((folder / "record.json").read_bytes())
        job = saved["request"]
        require(job["id"] == identifier)
        device = saved["device"]
        key, routes = available(state, device, CAPABILITY[job["action"]])
        if saved["state"] in FINAL:
            return {"id": identifier, "device": device, "state": saved["state"], "route": saved["committed"]}
        path = "/v1/transfers/" + identifier
        if saved["committed"]:
            # Once a commit might have reached a receiver only status may be read, never another POST.
            route = next((r for r in routes if r["kind"] == saved["committed"]), None)
            require(route, "Restore the original route preference to reconcile this transfer.")
            try:
                response = request(route, "GET", path)
            except (Offline, Refused):
                return report(folder, saved, "unconfirmed")
            observed = validate_status(key, route, saved, response)
            return report(folder, saved, "unconfirmed" if observed == "uploading" else observed)
        require(not status_only, "This transfer has not been committed.")
        if time.time() - saved["created"] > (60 if job["action"] == "paste" else 86400):
            return report(folder, saved, "expired")
        for route in routes:
            try:
                info = request(route, "GET", "/v1/capabilities")
                if job["action"] == "paste" and (info.get("session") != job["paste_session"] or not info["online"]):
                    continue
                if route["kind"] == "direct" and not info.get("online"):
                    continue
                result = request(route, "POST", "/v1/transfers", job)
                outcome = validate_status(key, route, saved, result)
                if outcome != "uploading":
                    saved["committed"] = route["kind"]
                    return report(folder, saved, outcome)
                present = result.get("parts")
                require(isinstance(present, list) and all(type(i) is int and 1 <= i <= saved["parts"] for i in present))
                for index in range(1, saved["parts"] + 1):
                    if index not in present:
                        request(route, "PUT", f"{path}/chunks/{index}", (folder / str(index)).read_bytes())
                available(state, device, CAPABILITY[job["action"]])
                saved["committed"] = route["kind"]
                report(folder, saved, "unconfirmed")
                result = request(route, "POST", path + "/complete", {})
                return report(folder, saved, validate_status(key, route, saved, result))
            except (Offline, Refused) as error:
                if saved["committed"]:
                    return report(folder, saved, "unconfirmed")
                if isinstance(error, Refused) and not (route["kind"] == "direct" and error.code == 409):
                    raise
        return report(folder, saved, "waiting")


def recent(state, clean=False):
    result = []
    for path in (state.root / "outbox").glob("*/record.json"):
        if path.parent.is_symlink() or path.is_symlink():
            continue
        try:
            doc = json.loads(path.read_bytes())
            identifier = identity(doc["request"]["id"])
            require(path.parent.name == identifier)
            age = time.time() - doc["created"]
            if clean and age > (7 * 86400 if doc["state"] in FINAL else 86400):
                with locked(path.parent):
                    for index in range(1, doc["parts"] + 1):
                        (path.parent / str(index)).unlink(missing_ok=True)
                    path.unlink(missing_ok=True)
                shutil.rmtree(path.parent, ignore_errors=True)
                continue
            result.append({"id": identifier, **{k: doc[k] for k in ("state", "device", "created", "committed")}})
        except (ValueError, OSError, TypeError, KeyError):
            continue
    return sorted(result, key=lambda row: row["created"], reverse=True)[:20]
