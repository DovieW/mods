"""Verified sender routes and private, per-device credentials."""
from __future__ import annotations

import hmac
import json
import re
import socket
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from portable import decode, identity, require, route_proof
import vault

WORK = "https://relay.example.invalid"
GRANTS = {"clipboard", "paste", "file", "preferences"}
POLICIES = {"auto", "direct", "relay"}
DELIVERY = {"auto", "websocket", "polling"}


class Offline(ConnectionError):
    pass


class Refused(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__({401: "Authorization expired or revoked.", 403: "Access denied.", 404: "No matching record.",
                          409: "Session changed or delivery already ended.", 507: "No remaining relay quota."}
                         .get(code, "Device refused this request."))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def origin(value):
    require(isinstance(value, str) and value.isascii() and 8 < len(value) < 300)
    parts = urlsplit(value)
    require(parts.scheme == "https" and parts.hostname and re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", parts.hostname)
            and value == "https://" + parts.hostname + (f":{parts.port}" if parts.port else ""),
            "The invitation must contain an HTTPS origin with a fully qualified host name.")
    return value


def service_headers(url):
    if url != WORK:
        return {}
    provider = vault.binding("relay-access", WORK)
    service = json.loads(vault.read(provider))
    return {"CF-Access-Client-Id": service["client_id"], "CF-Access-Client-Secret": service["client_secret"]}


def provision(client_id, secret):
    require(all(isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9._-]{16,2048}", v)
                for v in (client_id, secret)), "Invalid work credential.")
    vault.store(vault.binding("relay-access", WORK), json.dumps({"client_id": client_id, "client_secret": secret}))
    return {"configured": True}


def request(route, method, path, body=None, *, receiver=False):
    url = route["url"]
    if not (receiver and re.fullmatch(r"http://(?:127\.0\.0\.1|\[::1\]):[0-9]+", url)):
        origin(url)
    decode(route["token"], 32)
    require(path.startswith("/v1/") and re.fullmatch(r"/v1/[a-z0-9/_-]+", path))
    headers = {**service_headers(url), "Authorization": "Bearer " + route["token"], "Cache-Control": "no-store"}
    if isinstance(body, dict):
        body = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    elif body is not None:
        headers["Content-Type"] = "application/octet-stream"
    try:
        opener = build_opener(ProxyHandler({}), NoRedirect())
        req = Request(url + path, data=body, method=method, headers=headers)
        timeout = 3 if route.get("kind") == "direct" and method == "GET" else 30
        with opener.open(req, timeout=timeout) as reply:
            require(reply.status == 200 and reply.geturl() == url + path)
            raw = reply.read(2_097_153)
            require(len(raw) <= 2_097_152)
            result = json.loads(raw)
            require(isinstance(result, dict))
            return result
    except HTTPError as error:
        if error.code in (502, 503, 504, 521, 522, 523, 524):
            raise Offline() from None
        raise Refused(error.code) from None
    except (socket.timeout, URLError, OSError) as error:
        raise Offline("Device unreachable.") from error


def credential(device):
    return "device-" + identity(device).replace("-", "")


def private_device(device):
    return json.loads(vault.read(credential(device)))


def verify_invitation(invitation, existing=None):
    raw = json.loads(decode(invitation.strip()))
    require(isinstance(raw, dict) and type(raw.get("version")) is int)
    if raw["version"] == 1:
        require(not existing, "A legacy invitation cannot add or replace routes.")
        identity(raw["pair_id"])
        raw = {"device_id": raw["pair_id"], "key": raw["key"], "version": 1,
               "routes": [{**raw, "kind": "legacy"}], "allow": ["clipboard", "file", "paste"]}
    else:
        require(raw["version"] == 2)
    device = identity(raw["device_id"])
    if existing:
        require("key" not in raw and device == existing["device_id"] and raw["allow"] == existing["offered"],
                "An additional route must prove the existing device relationship.")
    key = existing["key"] if existing else raw["key"]
    decode(key, 32)
    allow = raw["allow"]
    require(isinstance(allow, list) and allow and all(isinstance(x, str) for x in allow) and
            sorted(set(allow)) == allow and set(allow) <= GRANTS)
    routes = raw["routes"]
    require(isinstance(routes, list) and 1 <= len(routes) <= 2)
    result = dict(existing["routes"]) if existing else {}
    for route in routes:
        require(type(route) is dict)
        kind = route["kind"]
        code = identity(route["pair_id"])
        url = origin(route["url"])
        require(type(route["expires_at"]) is int and time.time() < route["expires_at"] <= time.time() + 420,
                "This invitation expired or a device clock is incorrect.")
        decode(route["token"], 32)
        if raw["version"] == 2:
            require(kind in ("direct", "relay") and (url != WORK or kind == "relay"))
            require(hmac.compare_digest(route_proof(key, device, allow, route), route["proof"]),
                    "Invalid route proof.")
        require(kind not in result and all(other["pair_id"] != code for other in result.values()),
                "A route already exists. Preserve the current pairing.")
        result[kind] = {"kind": kind, "url": url, "pair_id": code, "token": route["token"]}
    require(existing or device in {r["pair_id"] for r in result.values()})
    return {"device_id": device, "key": key, "routes": result, "offered": allow}


def accept(state, invitation, name, allow, link=None):
    require(0 < len(name.strip()) <= 100 and name.isprintable(), "Provide a device label.")
    devices = state.get("devices", {})
    if link is not None:
        require(identity(link) in devices and not devices[link].get("revoked"))
    previous = private_device(link) if link else None
    data = verify_invitation(invitation, previous)
    device = data["device_id"]
    require(link or device not in devices, "Already paired.")
    require(allow and set(allow) <= set(data["offered"]), "Approve only capabilities offered by this device.")
    if link:
        require(set(allow) == set(devices[link]["allow"]), "Keep existing grants while linking.")
    for kind, route in list(data["routes"].items()):
        if previous and kind in previous["routes"]:
            continue
        try:
            claim = request(route, "POST", "/v1/claim", {})
            require(claim.get("pair_id", route["pair_id"]) == route["pair_id"])
            capabilities = request(route, "GET", "/v1/capabilities")
            detected = "relay" if capabilities.get("can_queue") is True else "direct"
            if kind == "legacy":
                data["routes"][detected] = {**data["routes"].pop(kind), "kind": detected}
            else:
                require(kind == detected, "The receiver advertised a different route.")
        except Offline:
            raise ValueError("Cannot confirm the new route. Reconnect and retry before invitation expiry.") from None
    vault.store(credential(device), json.dumps(data))
    devices[device] = {**devices.get(device, {"route": "auto", "mode": "auto"}), "name": name,
                       "allow": sorted(set(allow)), "routes": sorted(data["routes"])}
    state.set("devices", devices)
    return {"id": device, **devices[device]}


def available(state, device, grant=None):
    row = state.get("devices", {}).get(identity(device))
    require(row and not row.get("revoked") and (not grant or grant in row["allow"]),
            "Device or capability is unavailable. Review Devices and Trust.")
    private = private_device(device)
    require(private["device_id"] == device and (not grant or grant in private["offered"]))
    result = [private["routes"][kind] for kind in ("direct", "relay") if kind in private["routes"]
              and row["route"] in ("auto", kind)]
    require(result, "No eligible route.")
    return private["key"], result


def configure(state, device, policy, mode):
    devices = state.get("devices", {})
    row = devices.get(identity(device))
    require(row and not row.get("revoked") and policy in POLICIES and mode in DELIVERY)
    require(policy == "auto" or policy in row["routes"])
    if row["mode"] != mode:
        route = private_device(device)["routes"].get("relay")
        require(route, "Notifications apply to a relay route only.")
        require(request(route, "POST", "/v1/delivery", {"mode": mode}).get("mode") == mode)
    row.update(route=policy, mode=mode)
    state.set("devices", devices)
    return {"id": device, **row}


def revoke(state, device):
    devices = state.get("devices", {})
    require(identity(device) in devices)
    row = devices[device]
    row.update(allow=[], revoked=True)
    state.set("devices", devices)
    data = private_device(device)
    # Keep only bearer tokens for any unreachable revocation endpoints.
    pending = {}
    for kind, route in data["routes"].items():
        try:
            request(route, "DELETE", "/v1/claim")
        except Refused as error:
            if error.code != 401:
                pending[kind] = route
        except (Offline, ValueError):
            pending[kind] = route
    if pending:
        vault.store(credential(device), json.dumps({"routes": pending}))
        row.update(routes=sorted(pending))
    else:
        vault.location(credential(device)).unlink(missing_ok=True)
        devices.pop(device)
    state.set("devices", devices)
    return {"revoked": True, "pending": sorted(pending)}
