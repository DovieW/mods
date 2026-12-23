"""Client for the optional Android Mods Bluetooth handoff."""

import http.client
import json
import os
from pathlib import Path
import re


def handoff_config():
    config_dir = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    try:
        config = json.loads((config_dir / "instant-connect/phone-handoff.json").read_text())
    except FileNotFoundError:
        return {}
    if not isinstance(config, dict):
        raise ValueError("Invalid phone handoff settings")
    return config


def release_earbuds(config, address):
    try:
        request_android_mods(config, "release", address)
    except ConnectionRefusedError:
        return ("Phone connection refused. In Android Mods, open Bluetooth audio handoff "
                "and tap Start listener. Then select the earbuds again.")
    except OSError:
        return "Could not reach Android Mods. Check Tailscale on both devices and the phone listener."
    except (ValueError, KeyError, TypeError, http.client.HTTPException):
        return "Android Mods could not confirm release. You can try the laptop connection anyway."
    return None


def request_android_mods(config, action, address=None):
    host, port, token = config["host"], config["port"], config["token"]
    if (
        not isinstance(host, str)
        or not re.fullmatch(r"(?:[a-zA-Z0-9-]+\.){2,}ts\.net", host)
        or type(port) is not int
        or not 1 <= port <= 65535
        or not isinstance(token, str)
        or not re.fullmatch(r"[!-~]+", token)
    ):
        raise ValueError("Invalid Android Mods endpoint or token")

    states = {"release": "disconnected", "connect": "connected",
              "video-release": "disconnected", "video-target": "available"}
    expected = states[action]
    address_pattern = r"(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}"
    if action == "video-target":
        if address is not None:
            raise ValueError("Unexpected target")
        payload = {}
    else:
        if not isinstance(address, str) or not re.fullmatch(address_pattern, address):
            raise ValueError("Invalid Bluetooth address")
        payload = {"address": address.upper()}
    connection = http.client.HTTPConnection(host, port, timeout=12)
    try:
        connection.request(
            "POST", f"/v1/bluetooth/{action}",
            body=json.dumps(payload),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
        )
        with connection.getresponse() as response:
            if response.status != 200:
                raise ValueError(f"Android Mods returned HTTP {response.status}")
            reply = json.loads(response.read(1024))
            state = reply["state"]
            if action == "video-target":
                target = reply.get("address")
                if (state != expected or not isinstance(target, str)
                        or not re.fullmatch(address_pattern, target)):
                    raise ValueError("No eligible earphones")
                return target.upper()
            if state not in (expected, "not_paired"):
                raise ValueError(f"Android Mods did not confirm {expected}")
            return state
    finally:
        connection.close()
