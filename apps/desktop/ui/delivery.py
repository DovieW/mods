"""Shared operations behind Devices and Trust, Send, and Browser native messaging."""
from __future__ import annotations

import argparse
import getpass
import hashlib
import io
import json
import re
from pathlib import Path
import subprocess
import sys
import uuid

from catalog import HOST
from state import State
import outbox
import portable
from portable import decode, encode, identity, require
import routes


def receiver(state):
    path = state.root / "remote.json"
    return json.loads(path.read_bytes()) if path.is_file() else {}


def inventory(state):
    raw = receiver(state)
    records = {}
    for pair in raw.get("keys", {}):
        grant = raw.get("trust", {}).get(pair)
        if not grant:
            grant = {"name": "Existing pairing", "device_id": pair,
                     "route": "direct" if raw.get("listen") else "relay",
                     "allow": ["clipboard", "file", "paste"]}
        row = records.setdefault(grant["device_id"], {"name": grant["name"], "allow": grant["allow"], "routes": []})
        row["routes"].append(grant["route"])
    return {"receiving": records, "sending": state.get("devices", {}), "browser": state.get("browser.clients", {}),
            "pending_revocations": len(raw.get("revocations", {})), "folders": sorted(raw.get("folders", {})),
            "recent": outbox.recent(state)}


def discover():
    result = subprocess.run(["tailscale", "status", "--json"], capture_output=True, timeout=5)
    require(not result.returncode, "Local Tailnet status unavailable.")
    catalog = json.loads(result.stdout)
    devices = []
    for peer in (catalog.get("Peer") or {}).values():
        name = peer.get("DNSName", "").rstrip(".")
        if (peer.get("OS") in ("linux", "windows", "macOS") and name.endswith(".ts.net")
                and name.count(".") >= 3 and peer.get("UserID") == catalog.get("Self", {}).get("UserID")):
            devices.append({"host": name, "online": bool(peer.get("Online")), "platform": peer.get("OS")})
    return {"candidates": devices, "verified": False, "source": "Local Tailnet status only"}


def enroll_work(state, token):
    require(not receiver(state).get("relay_url"), "This receiver already has a Mods Relay enrollment.")
    require(re.fullmatch(r"[A-Za-z0-9_-]{43}", token), "Enter a one-time Mods Relay enrollment token.")
    result = subprocess.run([HOST, "remote", "enroll", routes.WORK, "--name", "Work PC"],
                            input=token, capture_output=True, text=True, timeout=45)
    require(not result.returncode, "Enrollment failed. Check the network, work credential and token expiry.")
    return {"next": "Start the receiver in this Windows session, then create a phone invitation under Pair."}


def invite(name, allow, link=None, work=False, personal_relay=None):
    require(name and allow, "Name the trusted device and select its capabilities.")
    args = [HOST, "remote", "invite-scoped", "--name", name, "--allow", ",".join(sorted(allow))]
    if link:
        args.extend(["--link", identity(link)])
    if personal_relay is not None:
        require(not work and personal_relay and routes.origin(personal_relay).split(":")[1].endswith(".ts.net"),
                "Enter the personal Tailnet HTTPS address of the same Mods Relay.")
        args.extend(["--personal-relay", personal_relay])
    if work:
        args.append("--work")
    result = subprocess.run(args, timeout=90, capture_output=True, text=True)
    require(not result.returncode, "Cannot create an invitation. Check receiver enrollment and available routes.")
    return result.stdout.strip()


def revoke(state, device):
    from routine_delivery import forget
    forget(state, identity(device))
    views = inventory(state)
    if identity(device) in views["browser"]:
        rows = views["browser"]
        rows.pop(device)
        state.set("browser.clients", rows)
        return {"revoked": True}
    if device in views["receiving"]:
        result = subprocess.run([HOST, "remote", "revoke", device], capture_output=True, timeout=90)
        require(not result.returncode or device not in inventory(state)["receiving"], "Could not revoke device.")
        return {"revoked": True, "pending": inventory(state)["pending_revocations"]}
    return routes.revoke(state, device)


def share(state, device, scopes):
    identity(device)
    choices = portable.select(state, scopes)
    if device in state.get("browser.clients", {}):
        clients = state.get("browser.clients")
        clients[device]["scopes"] = sorted(choices)
        state.set("browser.clients", clients)
        return {"device": device, "scopes": sorted(choices)}
    config = receiver(state)
    eligible = {key: v for key, v in config.get("trust", {}).items()
                if v["device_id"] == device and "preferences" in v["allow"] and key in config["keys"]}
    require(eligible, "Pair the device with preference access first.")
    envelope = portable.encrypt(config["keys"][next(iter(eligible))], device, choices)
    sent, pending = [], []
    for pair, grant in eligible.items():
        kind = grant["route"]
        if kind == "direct":
            route = {"url": "http://" + config["listen"], "token": config["receiver"]["token"]}
        else:
            auth = config.get("relay_receiver") or config["receiver"]
            route = {"url": config["relay_url"], "token": auth["token"]}
        try:
            reply = routes.request(route, "PUT", "/v1/pairs/" + identity(pair) + "/preferences", envelope, receiver=True)
            require(reply.get("id") == envelope["id"])
        except (routes.Offline, routes.Refused):
            pending.append(kind)
        else:
            sent.append(kind)
    require(sent, "No active route accepted the encrypted settings. Check device approval.")
    return {"device": device, "scopes": sorted(choices), "sent": sent, "unavailable": pending}


def fetch(state, device, accept=None):
    key, endpoints = routes.available(state, device, "preferences")
    for route in endpoints:
        try:
            bundle = routes.request(route, "GET", "/v1/preferences")
        except routes.Offline:
            continue
        except routes.Refused as error:
            if error.code == 404:
                continue
            raise
        checked = portable.decrypt(key, device, bundle)
        if accept:
            require(identity(accept) == bundle["id"], "Preferences changed. Preview the current snapshot again.")
            return {"applied": portable.apply(state, device, checked)}
        return {"id": bundle["id"], **checked}
    raise ValueError("No unexpired preferences are available.")


def browser_client(state, device, name, scopes):
    require(name and 0 < len(name) <= 100 and name.isprintable(), "Name this browser profile.")
    clients = state.get("browser.clients", {})
    clients[identity(device)] = {"name": name, "scopes": sorted(portable.select(state, scopes))}
    state.set("browser.clients", clients)
    return {"id": device, **clients[device]}


def browser_request(request, state):
    """Bind the client ID to its P-256 public key. The profile keeps its own non-exportable private key."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    require(state.enabled("browser-integration") and state.enabled("remote-send"))
    require(set(request) == {"protocol", "action", "public_key"} and request["protocol"] == 1)
    client = decode(request["public_key"], 65)
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), client)
    identifier = str(uuid.UUID(bytes=hashlib.sha256(client).digest()[:16], version=4))
    approved = state.get("browser.clients", {}).get(identifier)
    if request["action"] == "mods-device-status":
        return {"ok": True, "device_id": identifier, "scopes": approved["scopes"] if approved else []}
    require(request["action"] in ("mods-preferences", "mods-routines") and approved, "Approve this browser profile first.")
    ephemeral = ec.generate_private_key(ec.SECP256R1())
    shared = ephemeral.exchange(ec.ECDH(), peer)
    key = portable.derive(encode(shared), identifier, "mods/browser/v1")
    if request["action"] == "mods-routines":
        from routine_delivery import browser_envelope
        envelope = browser_envelope(state, identifier, encode(key))
    else:
        envelope = portable.encrypt(encode(key), identifier, portable.select(state, approved["scopes"]))
    return {"ok": True, "device_id": identifier,
            "public_key": encode(ephemeral.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)),
            "envelope": envelope}


def clipboard():
    from PySide6.QtWidgets import QApplication
    from image_source import encode as png
    app = QApplication.instance() or QApplication(["Send clipboard"])
    image = app.clipboard().image()
    if not image.isNull():
        return png(image.copy()), "image", "Clipboard.png", "image/png"
    text = app.clipboard().text()
    require(text, "The clipboard contains no image or text.")
    return text.encode(), "text", "Clipboard.txt", "text/plain"


def send(state, device, *, source=None, snapshot=None, paste=False, folder=None):
    outbox.recent(state, clean=True)
    if source:
        path = Path(source)
        require(path.is_file() and folder and not paste, "Choose a file and destination alias.")
        with path.open("rb") as stream:
            identifier = outbox.stage(state, device, "save", stream, kind="file", name=path.name,
                                      mime="application/octet-stream", folder=folder)
    else:
        content, kind, name, mime = snapshot or clipboard()
        session = outbox.capabilities(state, device)["session"] if paste else None
        require(not paste or session, "The receiving desktop needs an unlocked session.")
        identifier = outbox.stage(state, device, "paste" if paste else "save" if folder else "copy", io.BytesIO(content),
                                  kind=kind, name=name, mime=mime, session=session, folder=folder)
    return outbox.transfer(state, identifier)


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError("Check device arguments with mods " + self.prog + " --help.")


def parser(name):
    opts = Parser(prog=name, add_help=False, allow_abbrev=False)
    if name in ("devices trust", "devices invite"):
        opts.add_argument("--name", required=True)
        opts.add_argument("--allow", choices=sorted(routes.GRANTS), action="append", required=True)
        opts.add_argument("--link", metavar="DEVICE")
        if name.endswith("invite"):
            opts.add_argument("--work", action="store_true")
            opts.add_argument("--personal-relay")
        else:
            opts.add_argument("--browser", metavar="PROFILE_ID")
            opts.add_argument("--stdin", action="store_true")
            opts.add_argument("--scope", choices=sorted(portable.SCOPES), action="append")
    if name in ("devices revoke", "devices status", "devices configure", "devices share", "devices fetch",
                "send file", "send clipboard"):
        opts.add_argument("--device", required=True)
    if name == "devices configure":
        opts.add_argument("--route", choices=sorted(routes.POLICIES), required=True)
        opts.add_argument("--mode", choices=sorted(routes.DELIVERY), required=True)
    if name == "devices share":
        opts.add_argument("--scope", choices=sorted(portable.SCOPES), action="append", required=True)
    if name == "devices fetch":
        opts.add_argument("--accept", metavar="PREVIEW_ID")
    if name == "send file":
        opts.add_argument("file")
        opts.add_argument("--folder", required=True)
    if name == "send clipboard":
        opts.add_argument("--paste", action="store_true")
    if name in ("send retry", "send status"):
        opts.add_argument("transfer")
    return opts


def run(name, args):
    opts = parser(name).parse_args(args)
    state = State()
    if name == "devices list":
        return inventory(state)
    if name == "devices discover":
        return discover()
    if name == "devices status":
        return outbox.capabilities(state, opts.device)
    if name == "devices invite":
        require(sys.stdout.isatty(), "Display the invitation in Devices and Trust or an interactive terminal.")
        print(invite(opts.name, opts.allow, opts.link, opts.work, opts.personal_relay))
        return
    if name == "devices access":
        require(sys.stdin.isatty(), "Provision work credentials in an interactive session.")
        return routes.provision(getpass.getpass("Client ID • "), getpass.getpass("Client secret • "))
    if name == "devices trust":
        if opts.browser:
            require(opts.allow == ["preferences"] and opts.scope, "Choose browser preference scopes.")
            return browser_client(state, opts.browser, opts.name, opts.scope)
        require(sys.stdin.isatty() or opts.stdin, "Provide the invitation through a private prompt or --stdin.")
        invitation = sys.stdin.readline(16384) if opts.stdin else getpass.getpass("Invitation • ")
        return routes.accept(state, invitation, opts.name, opts.allow, opts.link)
    if name == "devices revoke":
        return revoke(state, opts.device)
    if name == "devices share":
        return share(state, opts.device, opts.scope)
    if name == "devices fetch":
        return fetch(state, opts.device, opts.accept)
    if name == "devices configure":
        return routes.configure(state, opts.device, opts.route, opts.mode)
    if name in ("send status", "send retry"):
        return outbox.transfer(state, opts.transfer, status_only=name == "send status")
    if name == "send file":
        return send(state, opts.device, source=opts.file, folder=opts.folder)
    if name == "send clipboard":
        return send(state, opts.device, paste=opts.paste)
    raise ValueError("Unknown device action.")
