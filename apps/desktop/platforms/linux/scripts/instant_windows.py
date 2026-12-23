"""One-shot KWin requests. Exchange window identities, never captions."""

import json
import os
import sys
import subprocess
import tempfile
import uuid
from pathlib import Path

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

from instant_display import read, save

SCRIPT = """
const windows = workspace.stackingOrder.filter(w => w.normalWindow && !w.deleted);
const id = w => String(w.internalId);
const visible = w => !w.minimized && (w.onAllDesktops ||
    w.desktops.some(d => d.id === workspace.currentDesktop.id)) &&
    (!w.activities.length || w.activities.includes(workspace.currentActivity));
const front = windows.filter(w => visible(w) && w.output.name === req.external &&
    w.pid !== req.pid).pop();
const window = windows.find(w => id(w) === req.id);
const active = workspace.activeWindow;
function snapshot(w) {
    return w ? {id:id(w), desktops:w.desktops.map(d => d.id), pinned:w.onAllDesktops} : null;
}
function perform() {
    if (req.op === "video") {
        if (!active || !visible(active)) return {source:""};
        const app = String(active.resourceClass).toLowerCase();
        const browser = /^(google-chrome(-stable)?|chrome|chromium(-browser)?|brave-browser|firefox|microsoft-edge)$/.test(app);
        const youtube = browser && / - YouTube(?: [—–-] .*|$)/.test(active.caption);
        return {source:app === "mpv" ? "mpv" : youtube ? "youtube" : "", process:active.pid};
    }
    if (req.op === "menu-pin") {
        const menu = workspace.stackingOrder.find(w => !w.deleted && !w.transient &&
            w.pid === req.pid && String(w.resourceClass) === "io.github.doview.instant-wifi-connect");
        if (!menu) return {error:"Instant Menu is no longer visible."};
        menu.keepAbove = req.enabled;
        menu.desktops = req.enabled ? [] : [workspace.currentDesktop];
        if (req.enabled) workspace.raiseWindow(menu);
        if (menu.keepAbove !== req.enabled || menu.onAllDesktops !== req.enabled)
            return {error:"KDE could not change the menu pin."};
        return {};
    }
    if (req.op === "inspect") {
        const fronts = {};
        for (const w of windows)
            if (visible(w) && w.pid !== req.pid && w.output)
                fronts[w.output.name] = snapshot(w);
        return {active:snapshot(active), front:snapshot(front), fronts:fronts,
            app:window ? String(window.resourceClass) : "",
            selected:snapshot(window)};
    }
    if (!window) return req.op === "restore" ? {} : {error:"Window closed."};
    if (req.op === "move") {
        const output = workspace.screens.find(o => o.name ===
            (window.output.name === req.external ? req.panel : req.external));
        if (!output || !window.moveableAcrossScreens) return {error:"Cannot move this window."};
        const full = window.fullScreen;
        workspace.sendClientToScreen(window, output);
        if (window.output !== output) return {error:"KWin could not move this window."};
        if (full && !window.fullScreen) window.fullScreen = true;
        workspace.raiseWindow(window);
        return {};
    }
    if (req.op === "pin") {
        if (req.external && front !== window) return {error:"External window changed. Refresh first."};
        if (window.onAllDesktops) return {error:"Window already pinned. Refresh first."};
        window.desktops = [];
        if (!window.onAllDesktops) return {error:"KWin could not pin this window."};
    } else if (window.onAllDesktops) {
        const desks = workspace.desktops.filter(d => req.desktops.includes(d.id));
        window.desktops = desks.length ? desks : [workspace.currentDesktop];
    }
    return snapshot(window);
}
try { reply(perform()); } catch (e) { reply({error:String(e)}); }
"""


def request(op="inspect", **values):
    # A private GLib main loop must never dispatch Qt events from a worker.
    process = subprocess.run(
        [sys.executable, __file__],
        input=json.dumps(dict(op=op, pid=os.getpid(), **values)),
        text=True,
        capture_output=True,
        timeout=5,
    )
    if process.returncode:
        raise RuntimeError(
            process.stderr.splitlines()[-1] if process.stderr else "KWin unavailable"
        )
    return json.loads(process.stdout)


def dispatch(values):
    name = "io.github.doview.Instant.w" + uuid.uuid4().hex
    loop = GLib.MainLoop()
    result = {}

    class Reply(dbus.service.Object):
        @dbus.service.method(
            "io.github.doview.Instant", in_signature="s", out_signature=""
        )
        def Done(self, data):
            result.update(json.loads(data), ok=True)
            loop.quit()

    bus = dbus.SessionBus(private=True, mainloop=DBusGMainLoop())
    bus.request_name(name)
    receiver = Reply(bus, "/Instant")
    kwin = dbus.Interface(
        bus.get_object("org.kde.KWin", "/Scripting"), "org.kde.kwin.Scripting"
    )
    values.setdefault("external", "")
    prefix = "const req=" + json.dumps(values)
    prefix += (
        ';function reply(v){callDBus("'
        + name
        + '","/Instant","io.github.doview.Instant","Done",JSON.stringify(v));}\n'
    )
    try:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "request.js"
            path.write_text(prefix + SCRIPT)
            index = kwin.loadScript(str(path), name, signature="ss")
            try:
                obj = bus.get_object("org.kde.KWin", f"/Scripting/Script{index}")
                obj.run(dbus_interface="org.kde.kwin.Script")
                timer = GLib.timeout_add(1800, loop.quit)
                loop.run()
                if result:
                    GLib.source_remove(timer)
            finally:
                kwin.unloadScript(name)
    finally:
        receiver.remove_from_connection()
        bus.close()
    if not result or "error" in result:
        raise RuntimeError(result.get("error", "KWin did not respond."))
    return result


def pin(front, external=""):
    old = read("pins", {})
    if front["pinned"]:
        request("restore", id=front["id"], desktops=old.pop(front["id"], []))
    else:
        old[front["id"]] = front["desktops"]
        request("pin", id=front["id"], external=external)
    save("pins", old)


if __name__ == "__main__":
    print(json.dumps(dispatch(json.load(sys.stdin))))
