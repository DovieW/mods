"""KScreen layout transactions and independent PowerDevil brightness."""

from copy import deepcopy
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

import dbus

STATE = (
    Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state"))
    / "mods/instant-menu"
)


def run(*args, timeout=6):
    p = subprocess.run(
        args,
        text=True,
        capture_output=True,
        timeout=timeout,
        env={**os.environ, "LC_ALL": "C"},
    )
    if p.returncode:
        raise RuntimeError(p.stderr.strip()[:240] or f"{args[0]} failed")
    return p.stdout.strip()


def save(name, value):
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = STATE / name
    tmp = path.with_suffix("." + uuid.uuid4().hex)
    tmp.write_text(json.dumps(value))
    tmp.chmod(0o600)
    tmp.replace(path)


def read(name, default=None):
    path = STATE / name
    return json.loads(path.read_text()) if path.exists() else default


def screens():
    result = {}
    for item in json.loads(run("kscreen-doctor", "-j"))["outputs"]:
        if not item["connected"]:
            continue
        name = item["name"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
            raise ValueError("Unsupported display connector")
        edid = next(Path("/sys/class/drm").glob("card*-" + name + "/edid"), None)
        try:
            raw = edid.read_bytes() if edid else b""
        except OSError:
            raw = b""
        mode = next(
            (m for m in item["modes"] if m["id"] == item["currentModeId"]), None
        )
        if not mode:
            mode = next(
                (m for m in item["modes"] if m["id"] in item["preferredModes"]), None
            )
        if not mode:
            raise ValueError("No usable mode for " + name)
        result[name] = dict(
            panel=name.startswith(("eDP", "LVDS", "DSI")),
            identity=hashlib.sha256(raw or name.encode()).hexdigest(),
            enabled=item["enabled"],
            primary=item["priority"] == 1,
            mirror=bool(item["replicationSource"]),
            pos=list(map(item["pos"].get, ("x", "y"))),
            scale=item["scale"] or 1,
            mode=mode["name"],
            modes={m["name"]: m["size"] for m in item["modes"]},
            preferred=next(
                (m["name"] for m in item["modes"] if m["id"] in item["preferredModes"]),
                None,
            ),
            size=mode["size"],
            rotation=item["rotation"],
        )
    return result


def pair(outputs):
    panels = [name for name, x in outputs.items() if x["panel"]]
    others = [name for name, x in outputs.items() if not x["panel"]]
    if len(panels) != 1 or len(others) != 1:
        raise ValueError("Connect one external screen and the laptop panel.")
    return panels[0], others[0]


def position(outputs):
    panel, external = pair(outputs)
    a, b = outputs[panel], outputs[external]
    if not a["enabled"]:
        return "External only"
    if not b["enabled"]:
        return "Laptop only"
    if a["mirror"] or b["mirror"] or a["pos"] == b["pos"]:
        return "Mirror"
    x, y = a["pos"]
    u, v = b["pos"]
    if abs(x - u) > abs(y - v):
        return "Left" if u < x else "Right"
    return "Above" if v < y else "Below"


DIRECTIONS = ("Left", "Above", "Below", "Right")


def layout(outputs, action):
    result = deepcopy(outputs)
    panel, external = pair(result)
    a, b = result[panel], result[external]
    if action == "Primary":
        if position(result) not in DIRECTIONS:
            raise ValueError("Extend displays before changing primary.")
        a["primary"], b["primary"] = b["primary"], a["primary"]
        return result
    if action == "Extend":
        action = read("positions", {}).get(b["identity"], "Right")
    if action not in (*DIRECTIONS, "Laptop only", "External only", "Mirror"):
        raise ValueError("Unknown arrangement")
    a["enabled"], b["enabled"] = action != "External only", action != "Laptop only"
    if (
        action not in DIRECTIONS
        or not outputs[panel]["enabled"]
        or not outputs[external]["enabled"]
    ):
        a["primary"], b["primary"] = a["enabled"], not a["enabled"]
    a["mirror"], b["mirror"] = False, action == "Mirror"
    a["pos"], b["pos"] = [0, 0], [0, 0]
    if action in DIRECTIONS:
        first, second = (b, a) if action in ("Left", "Above") else (a, b)
        axis = int(action in ("Above", "Below"))
        dimension = ("width", "height")[axis ^ int(first["rotation"] in (2, 8))]
        second["pos"][axis] = int(first["size"][dimension] / first["scale"] + 0.5)
    return result


@dataclass(frozen=True)
class Preset:
    connector: str
    identity: str
    mode: str


def resolutions(item):
    """Use the closest advertised refresh rate for each size."""
    current = float(item["mode"].split("@")[1])
    choices = {}

    def distance(mode):
        return abs(float(mode.split("@")[1]) - current)

    for mode in sorted(item["modes"], key=distance):
        choices.setdefault(mode.split("@")[0], mode)
    return sorted(
        choices.values(),
        key=lambda m: (
            m.split("@")[0] != (item.get("preferred") or "").split("@")[0],
            -item["modes"][m]["width"],
            -item["modes"][m]["height"],
        ),
    )


def extent(item):
    size = item["size"]
    dims = [size["width"], size["height"]]
    if item["rotation"] in (2, 8):
        dims.reverse()
    return [round(d / item["scale"]) for d in dims]


def preset_layout(outputs, preset):
    result = deepcopy(outputs)
    item = result.get(preset.connector)
    if not item or item["identity"] != preset.identity or not item["enabled"]:
        raise ValueError("Display changed. Refresh and choose the screen again.")
    if preset.mode not in item["modes"]:
        raise ValueError("This display no longer supports that preset.")
    if len(outputs) > 2 and any(x["mirror"] for x in outputs.values()):
        raise ValueError("Use KDE Display Settings for this mirrored setup.")
    before = extent(item)
    item.update(mode=preset.mode, size=item["modes"][preset.mode])
    # Preserve the offsets along the shared edge, including rotated displays.
    for axis, (old, new) in enumerate(zip(before, extent(item))):
        for other in result.values():
            if other["enabled"] and other["pos"][axis] >= item["pos"][axis] + old:
                other["pos"][axis] += new - old
    return result


def apply(target):
    live = screens()
    if set(live) != set(target) or any(
        x["identity"] != target[k]["identity"] for k, x in live.items()
    ):
        if len(live) == 1 and next(iter(live.values()))["panel"]:
            name = next(iter(live))
            if name in target and target[name]["enabled"]:
                target = {
                    name: dict(target[name], mirror=False, primary=True, pos=[0, 0])
                }
            else:
                run(
                    "kscreen-doctor",
                    f"output.{name}.enable",
                    f"output.{name}.position.0,0",
                )
                return
        else:
            raise RuntimeError("Connected screens changed. Reopen the menu.")
    args = []
    for name, x in target.items():
        prefix = "output." + name + "."
        if not x["enabled"]:
            args.extend([prefix + "mirror.none", prefix + "disable"])
            continue
        source = (
            next(other for other in target if other != name) if x["mirror"] else "none"
        )
        args.extend([prefix + "enable", prefix + "mirror." + source])
        if x["mode"] != live[name]["mode"]:
            args.append(prefix + "mode." + x["mode"])
        if x["scale"] != live[name]["scale"]:
            args.append(prefix + "scale." + str(x["scale"]))
        args.append(prefix + "position.%s,%s" % tuple(x["pos"]))
        if x["primary"]:
            args.append(prefix + "priority.1")
    run("kscreen-doctor", *args)
    for _ in range(8):
        actual = screens()
        if all(
            k in actual
            and x["enabled"] == actual[k]["enabled"]
            and (
                not x["enabled"]
                or all(
                    actual[k][key] == x[key]
                    for key in ("mirror", "primary", "pos", "scale", "mode")
                )
            )
            for k, x in target.items()
        ):
            return
        time.sleep(0.15)
    raise RuntimeError("KDE did not confirm the requested layout.")


def rollback(token):
    pending = STATE / ("pending-" + token)
    try:
        pending.rename(STATE / ("reverting-" + token))
    except FileNotFoundError:
        return
    apply(read("reverting-" + token))
    (STATE / ("reverting-" + token)).unlink()


def change(action):
    before = screens()
    if isinstance(action, Preset):
        after = preset_layout(before, action)
    else:
        after = read("previous") if action == "Restore" else layout(before, action)
    if not after:
        raise ValueError("No previous layout saved.")
    return apply_transaction(before, after)


def apply_transaction(before, after):
    token = uuid.uuid4().hex
    save("previous", before)
    save("pending-" + token, before)
    subprocess.Popen(
        [sys.executable, __file__, token],
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        apply(after)
    except Exception:
        rollback(token)
        raise
    return token, after, before


def keep(token, after, remember=True):
    (STATE / ("pending-" + token)).unlink()
    if (
        remember
        and len(after) == 2
        and sum(x["panel"] for x in after.values()) == 1
        and position(after) in DIRECTIONS
    ):
        known = read("positions", {})
        known[after[pair(after)[1]]["identity"]] = position(after)
        save("positions", known)


def lights(selected=None, percent=None):
    service = "org.kde.ScreenBrightness"
    path = "/org/kde/ScreenBrightness"
    interface = service + ".Display"
    bus = dbus.SessionBus(private=True)
    try:
        root = bus.get_object(service, path)
        rows = []
        for name in root.Get(
            service, "DisplaysDBusNames", dbus_interface=dbus.PROPERTIES_IFACE
        ):
            obj = bus.get_object(service, path + "/" + name)
            props = obj.GetAll(interface, dbus_interface=dbus.PROPERTIES_IFACE)
            maximum = int(props["MaxBrightness"])
            if maximum <= 0:
                continue
            identity = (str(name), bool(props["IsInternal"]), str(props["Label"]))
            if selected == identity:
                obj.SetBrightness(
                    dbus.Int32(round(percent * maximum / 100)),
                    dbus.UInt32(0),
                    dbus_interface=interface,
                )
                return
            rows.append((identity, round(int(props["Brightness"]) * 100 / maximum)))
        if selected:
            raise ValueError("Display disconnected")
        return rows
    finally:
        bus.close()


def arrival_layout(outputs):
    """Prefer Full HD without forcing an unsupported timing or changing scale."""
    panel, external = pair(outputs)
    result = deepcopy(outputs)
    monitor = result[external]
    for mode in resolutions(monitor):
        if monitor["modes"][mode] == {"width": 1920, "height": 1080}:
            monitor.update(mode=mode, size=monitor["modes"][mode])
            break
    result[panel]["primary"] = True
    monitor["primary"] = False
    return layout(result, "Above")


def apply_arrival(outputs):
    target = arrival_layout(outputs)
    if target != outputs:
        token, after, _ = apply_transaction(outputs, target)
        keep(token, after)
    if Path("/usr/share/kwin/scripts/virtualdesktopsonlyonprimary").is_dir():
        args = (
            "--file",
            "kwinrc",
            "--group",
            "Plugins",
            "--key",
            "virtualdesktopsonlyonprimaryEnabled",
        )
        if run("kreadconfig6", *args, "--default", "false") != "true":
            run("kwriteconfig6", *args, "true")
            run("qdbus6", "org.kde.KWin", "/KWin", "org.kde.KWin.reconfigure")


def connected_monitors():
    names = set()
    for status in Path("/sys/class/drm").glob("card*-*/status"):
        name = status.parent.name.split("-", 1)[1]
        if name.startswith(("eDP", "LVDS", "DSI", "Virtual", "Writeback")):
            continue
        try:
            if status.read_text().strip() == "connected":
                names.add(name)
        except FileNotFoundError:
            continue
    return names


def configure_arrival(name):
    # KScreen can lag the DRM event while KDE restores its saved arrangement.
    for _ in range(6):
        time.sleep(0.5)
        if connected_monitors() != {name}:
            return
        if any(
            "closed" in path.read_text()
            for path in Path("/proc/acpi/button/lid").glob("*/state")
        ):
            return
        try:
            outputs = screens()
            panel, external = pair(outputs)
        except (ValueError, RuntimeError):
            continue
        if external == name:
            if not outputs[panel]["enabled"] and not list(
                Path("/proc/acpi/button/lid").glob("*/state")
            ):
                return
            apply_arrival(outputs)
            return


def watch_monitors():
    import pyudev

    monitor = pyudev.Monitor.from_netlink(pyudev.Context())
    monitor.filter_by("drm")
    monitor.start()
    previous = set()
    while True:
        try:
            current = connected_monitors()
            added = current - previous
            previous = current
            if len(current) == 1 and added:
                configure_arrival(next(iter(added)))
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            print(
                f"External display setup failed: {error}", file=sys.stderr, flush=True
            )
        monitor.poll()


if __name__ == "__main__":
    if sys.argv[1:] == ["--watch-monitors"]:
        watch_monitors()
        sys.exit(0)
    time.sleep(15)
    rollback(uuid.UUID(sys.argv[1]).hex)
