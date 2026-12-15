#!/usr/bin/python3
"""Lend one FIDO interface over SSH for a foreground Chrome USB prompt."""

import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

SINK = "/usr/local/bin/fido-forward"
SOURCE = Path.home() / ".local/libexec/fido-forward"
INSERT = "Insert your security key and touch it"
TITLE = "Use your security key with "
FIDO = bytes.fromhex("06 d0 f1 09 01 a1 01")


def keys(root=Path("/sys/class/hidraw")):
    return [
        entry
        for entry in root.glob("hidraw*")
        if FIDO in (entry / "device/report_descriptor").read_bytes()
    ]


def source():
    # The SSH account owns the seat. A locked laptop may lend its key while
    # the desktop must be unlocked. Never pick between multiple keys.
    devices = keys()
    if len(devices) != 1:
        raise SystemExit("Expected one security key")
    device = devices[0]
    model = (Path.home() / ".config/mods/nearby-key-model").read_text().strip().upper()
    if not re.fullmatch(r"[0-9A-F]{4}:[0-9A-F]{4}", model) or not (
        device / "device"
    ).resolve().name.startswith(f"0003:{model}."):
        raise SystemExit("Unexpected key model")
    node = "/dev/" + device.name
    if subprocess.run(["fuser", "-s", node], timeout=2).returncode != 1:
        raise SystemExit("Key busy")
    if not os.access(node, os.R_OK | os.W_OK):
        raise SystemExit("Key inaccessible")
    if sys.argv[1:] == ["--check-source"]:
        return
    os.execv(
        "/usr/bin/timeout",
        ["timeout", "-k", "2", "55", str(SOURCE), "--source", "-d", node],
    )


def unlocked():
    result = subprocess.check_output(
        [
            "loginctl",
            "show-session",
            "auto",
            "-p",
            "Active",
            "-p",
            "LockedHint",
            "-p",
            "Remote",
            "-p",
            "Seat",
        ],
        timeout=1,
    )
    return set(result.splitlines()) == {
        b"Active=yes",
        b"LockedHint=no",
        b"Remote=no",
        b"Seat=seat0",
    }


def active(node, api):
    states = node.get_state_set()
    return all(
        states.contains(s) for s in (api.StateType.ACTIVE, api.StateType.SHOWING)
    )


def inserting(dialog, api):
    stack = [dialog]
    for _ in range(64):
        if not stack:
            break
        node = stack.pop()
        role = node.get_role_name()
        if role == "static" and node.get_state_set().contains(api.StateType.SHOWING):
            if node.get_name() == INSERT:
                return True
        elif role in ("dialog", "panel", "filler", "section", "grouping"):
            stack.extend(child for child in node if child)
    return False


def prompts(api, domains, previous):
    for app in api.get_desktop(0):
        if not app or app.get_name() != "Google Chrome":
            continue
        pid = app.get_process_id()
        if os.readlink(f"/proc/{pid}/exe") != "/opt/google/chrome/chrome":
            continue
        app.clear_cache()
        for frame in app:
            if not frame or frame.get_role_name() != "frame" or not active(frame, api):
                continue
            frame.clear_cache()
            frame.get_attributes()  # Activate Chrome's native accessibility tree.
            for dialog in frame:
                if (
                    not dialog
                    or dialog.get_role_name() != "dialog"
                    or not active(dialog, api)
                ):
                    continue
                identity = (pid, dialog.path)
                # Chrome changes sheets to PIN and touch within the same modal.
                if identity == previous or (
                    dialog.get_name() in {TITLE + d for d in domains}
                    and inserting(dialog, api)
                ):
                    yield identity


def installed():
    return os.access(SINK, os.X_OK)


def offer_setup(host):
    # The local machine provisions the installer. No arguments from Chrome
    # or the SSH peer are ever passed to the administrator prompt.
    helper = Path.home() / ".local/libexec/mods-install-nearby-key"
    if not os.access(helper, os.X_OK):
        return False
    check = subprocess.run(
        [
            str(Path(__file__).with_name("nearby-key-ssh")),
            host,
            "~/.local/libexec/nearby_key.py --check-source",
        ],
        timeout=9,
        stdin=subprocess.DEVNULL,
    )
    if check.returncode or not unlocked() or keys():
        return False
    dialog = ["/usr/bin/kdialog", "--title", "Desktop Mods · Nearby Security Key"]
    choice = subprocess.run(
        [
            *dialog,
            "--yes-label",
            "Set up",
            "--no-label",
            "Not now",
            "--yesno",
            "Set up your nearby security key for Chrome?\n\n"
            "KDE will ask for administrator approval to install the virtual key helper. "
            "During sign-in, other apps on this desktop can also access the key for up to 45 seconds. "
            "Your PIN and touch stay with Chrome and the key.",
        ],
        timeout=60,
    )
    if choice.returncode or not unlocked() or keys():
        return False
    result = subprocess.run(
        ["/usr/bin/pkexec", "--disable-internal-agent", str(helper)],
        stdin=subprocess.DEVNULL,
    )
    if result.returncode == 0 and installed():
        return True
    if result.returncode != 126:
        subprocess.run(
            [
                *dialog,
                "--error",
                "Nearby key setup did not finish. "
                "Plug in a local key or retry on the next sign-in.",
            ],
            timeout=30,
        )
    return False


def connect(host):
    env = dict(
        os.environ,
        FIDO_FORWARD_REMOTE="~/.local/libexec/nearby_key.py",
        FIDO_FORWARD_SSH=str(Path(__file__).with_name("nearby-key-ssh")),
    )
    return subprocess.Popen(
        ["/usr/bin/timeout", "-k", "2", "46", SINK, "-R", host],
        env=env,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=2)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()


class Lease:
    def __init__(self, host):
        self.host = host
        self.current = self.child = None
        self.deadline = 0
        self.offered = None

    def close(self):
        if self.child:
            stop(self.child)
            self.child = None

    def update(self, matches, now):
        prompt = matches[0] if len(matches) == 1 else None
        if self.current != prompt:
            self.close()
            self.current = prompt
            if prompt and not keys() and unlocked():
                if not installed():
                    if self.offered != prompt:
                        self.offered = prompt
                        if offer_setup(self.host):
                            # Setup took focus. Require a fresh native insert prompt.
                            self.current = None
                    return
                self.deadline = now + 45
                self.child = connect(self.host)
        elif self.child and (
            now >= self.deadline or self.child.poll() is not None or not unlocked()
        ):
            self.close()


def watch(host, *domains):
    if (
        not re.fullmatch(r"[a-z0-9][a-z0-9-]*[.][a-z0-9-]+[.]ts[.]net", host)
        or not domains
    ):
        raise SystemExit("Supply a full MagicDNS hostname and allowed relying parties")
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib

    Atspi.init()
    Atspi.set_timeout(150, 150)
    lease = Lease(host)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        while True:
            try:
                found = list(
                    prompts(Atspi, domains, lease.current if lease.child else None)
                )
                lease.update(found, time.monotonic())
            except (GLib.Error, OSError, subprocess.SubprocessError):
                lease.close()
            time.sleep(0.4 if lease.child else 0.85)
    finally:
        lease.close()


if __name__ == "__main__":
    if sys.argv[1] in ("--source", "--check-source"):
        source()
    else:
        watch(*sys.argv[1:])
