"""Session controls. Only stop inhibitors and overrides created by this menu."""

import json
from pathlib import Path
import subprocess
import time

from instant_display import STATE, apply, pair, read, run, save, screens
from instant_windows import request

HERE = Path(__file__).resolve().parent


def audio():
    result = []
    for kind in ("sink", "source"):
        default = run("pactl", "get-default-" + kind)
        rows = json.loads(run("pactl", "-f", "json", "list", kind + "s"))
        for row in rows:
            if row["name"].endswith(".monitor"):
                continue
            if row["name"] != default and any(
                port["name"] == row["active_port"]
                and port["availability"] == "not available"
                for port in row.get("ports", [])
            ):
                continue
            volume = int(
                next(iter(row["volume"].values()))["value_percent"].rstrip("%")
            )
            result.append(
                (
                    kind,
                    row["name"],
                    row["description"],
                    row["name"] == default,
                    row["mute"],
                    volume,
                )
            )
    return result


def tailscale():
    data = json.loads(run("tailscale", "status", "--json"))
    nodes = [
        (p["DNSName"].rstrip("."), p["ExitNode"], p["Online"])
        for p in (data.get("Peer") or {}).values()
        if p.get("ExitNodeOption") or p.get("ExitNode")
    ]
    return data["BackendState"], nodes


def profiles():
    return run("powerprofilesctl", "get"), run("powerprofilesctl", "list")


OPTIONS = {"quiet": ["--notifications"], "awake": ["--screenSaver", "--power"]}


def unit(kind):
    return "mods-instant-" + kind + ".service"


def active(kind):
    return (
        subprocess.run(
            ["systemctl", "--user", "is-active", "--quiet", unit(kind)], timeout=3
        ).returncode
        == 0
    )


def inhibit(kind, seconds):
    args = OPTIONS[kind.removeprefix("talk-")]
    if active(kind):
        run("systemctl", "--user", "stop", unit(kind))
    if seconds:
        run(
            "systemd-run",
            "--user",
            "--collect",
            "--unit=" + unit(kind),
            "/usr/bin/kde-inhibit",
            *args,
            "/usr/bin/sleep",
            str(seconds),
        )
        time.sleep(0.25)
        if not active(kind):
            raise RuntimeError("KDE could not start the requested override.")


def copyq(action):
    return run(str(HERE / "copyq-presentation"), action, timeout=90)


def begin(before, after):
    if read("presentation"):
        raise ValueError("End the previous presentation first.")
    _, external = pair(before)
    state = {"before": before, "after": after}
    save("presentation", state)
    try:
        status = copyq("status")
        if "needs recovery" in status:
            raise ValueError("Recover CopyQ presentation mode first.")
        inhibit("talk-quiet", 10800)
        inhibit("talk-awake", "infinity")
        if "is off" in status:
            state["clipboard"] = True
            save("presentation", state)
            copyq("start")
        front = request(external=external)["front"]
        if front and not front["pinned"]:
            state["pin"] = front
            save("presentation", state)
            request("pin", id=front["id"], external=external)
        return (
            "Presentation active."
            if front
            else "Presentation active. Move a window to the external screen to pin it."
        )
    except Exception:
        end()
        raise


def end():
    state = read("presentation")
    if not state:
        return
    errors = []

    def restore(key, operation):
        if key not in state:
            return
        try:
            operation()
            state.pop(key)
            save("presentation", state)
        except Exception as error:
            errors.append(str(error))

    if "pin" in state:
        window = state["pin"]
        restore(
            "pin",
            lambda: request("restore", id=window["id"], desktops=window["desktops"]),
        )

    def restore_layout():
        current = screens()
        if current == state["after"] or (
            len(current) == 1 and next(iter(current.values()))["panel"]
        ):
            apply(state["before"])

    restore("before", restore_layout)
    restore("clipboard", lambda: copyq("stop"))
    for kind in ("talk-awake", "talk-quiet"):
        try:
            inhibit(kind, 0)
        except Exception as error:
            errors.append(str(error))
    if errors:
        raise RuntimeError("Retry End presentation. " + " ".join(errors))
    (STATE / "presentation").unlink()
    return "Presentation ended."
