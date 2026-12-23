"""Linux Instant Connect. Only send the chosen device address to Android."""

from __future__ import annotations

import http.client
import json
import os
import select
import subprocess
import sys
import time
from contextlib import closing

from dbus.exceptions import DBusException
from instant_connect_handoff import handoff_config, request_android_mods

BROWSERS = {
    "chrome",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "brave",
    "firefox",
    "msedge",
}
DEVICE = "org.bluez.Device1"
FAILURES = (
    DBusException,
    OSError,
    RuntimeError,
    ValueError,
    TypeError,
    KeyError,
    subprocess.SubprocessError,
    http.client.HTTPException,
)


def pulse(*args):
    return subprocess.run(
        ["/usr/bin/pactl", "--format=json", *args],
        capture_output=True,
        text=True,
        check=True,
        timeout=3,
    ).stdout


def streams():
    active = {}
    for item in json.loads(pulse("list", "sink-inputs")):
        props = item.get("properties", {})
        exe = props.get("application.process.binary")
        source = "mpv" if exe == "mpv" else "youtube" if exe in BROWSERS else None
        if (
            not source
            or item.get("corked") is not False
            or item.get("mute") is not False
            or props.get("media.role") in {"phone", "communication", "event"}
            or not any(
                channel["value"] > 0 for channel in item.get("volume", {}).values()
            )
        ):
            continue
        active[item["index"]] = (source, str(props.get("application.process.id", "")))
    return active


def focused(stream):
    from instant_windows import request

    window = request("video")
    source, pid = stream
    return window.get("source") == source and (
        source != "mpv" or str(window.get("process")) == pid
    )


def paired(address):
    import dbus

    with closing(dbus.SystemBus(private=True)) as bus:
        manager = dbus.Interface(
            bus.get_object("org.bluez", "/"), "org.freedesktop.DBus.ObjectManager"
        )
        objects = manager.GetManagedObjects(timeout=3)
        matches = []
        for path, interfaces in objects.items():
            device = interfaces.get(DEVICE, {})
            if (
                device.get("Address") != address
                or not device.get("Paired")
                or device.get("Blocked")
            ):
                continue
            adapter = objects.get(device["Adapter"], {}).get("org.bluez.Adapter1", {})
            if adapter.get("Powered"):
                matches.append((str(path), bool(device.get("Connected"))))
        return matches[0] if len(matches) == 1 else None


def connect(path):
    import dbus

    with closing(dbus.SystemBus(private=True)) as bus:
        device = bus.get_object("org.bluez", path)
        dbus.Interface(device, DEVICE).Connect(timeout=10)


def output(address):
    for sink in json.loads(pulse("list", "sinks")):
        props = sink.get("properties", {})
        if not sink["name"].startswith("bluez_output."):
            continue
        if props.get("api.bluez5.address") == address or sink["name"].startswith(
            "bluez_output." + address.replace(":", "_") + "."
        ):
            return sink
    return None


def selected(index, target):
    return any(
        row["index"] == index and str(row["sink"]) == str(target["index"])
        for row in json.loads(pulse("list", "sink-inputs"))
    )


def transfer(config, index, stream, enabled):
    def current():
        return (
            enabled()
            and streams().get(index) == stream
            and focused(stream)
            and enabled()
        )

    if not current():
        return
    address = request_android_mods(config, "video-target")
    match = paired(address)
    if not match:
        return "Pair the phone’s earphones with this computer first."
    path, connected = match
    released = False
    if not connected:
        if not current() or paired(address) != match or not enabled():
            return
        if request_android_mods(config, "video-release", address) != "disconnected":
            return
        released = True
    try:
        if released:
            if not current():
                raise RuntimeError("Playback ended")
            connect(path)
        deadline = time.monotonic() + 6
        while enabled():
            sink = output(address)
            if sink:
                if not current():
                    raise RuntimeError("Playback changed")
                if not selected(index, sink):
                    pulse("move-sink-input", str(index), sink["name"])
                if selected(index, sink):
                    return "Video is playing through your earphones."
                break
            if time.monotonic() >= deadline:
                break
            time.sleep(0.25)
        raise RuntimeError("Audio output unavailable")
    except FAILURES:
        # Restore only after a confirmed release and a failed desktop connection.
        # Never reset either adapter or disconnect an existing desktop session.
        if released and paired(address) == (path, False):
            request_android_mods(config, "connect", address)
        return "Couldn’t verify the video audio output."


def enabled():
    # The tray closes this pipe on opt-out or exit.
    return not select.select([sys.stdin], [], [], 0)[0]


def monitor():
    config = handoff_config().get("android_mods")
    if not config:
        print(
            "Set up the Android Mods connection in Instant Connect first.", flush=True
        )
        return 1
    with subprocess.Popen(
        ["/usr/bin/pactl", "subscribe"],
        stdout=subprocess.PIPE,
        env={**os.environ, "LC_ALL": "C"},
        stdin=subprocess.DEVNULL,
    ) as events:
        try:
            previous = streams()  # Never take over a video already playing at startup.
            print("Watching for YouTube and mpv playback.", flush=True)
            while enabled():
                ready = select.select([sys.stdin, events.stdout], [], [])[0]
                if sys.stdin in ready:
                    return 0
                batch = os.read(events.stdout.fileno(), 65536)
                if not batch:
                    return 1
                if b" on sink-input " not in batch:
                    continue
                time.sleep(
                    0.25
                )  # Let the player create its window and settle the stream.
                active = streams()
                started = [i for i in active if active[i] != previous.get(i)]
                previous = active
                if len(started) != 1:
                    continue
                index = started[0]
                try:
                    status = transfer(config, index, active[index], enabled)
                    if status:
                        print(status, flush=True)
                except FAILURES:
                    print(
                        "Phone or earphones unavailable. Check Bluetooth audio handoff.",
                        flush=True,
                    )
        finally:
            events.terminate()
    return 0


if __name__ == "__main__":
    sys.exit(monitor())
