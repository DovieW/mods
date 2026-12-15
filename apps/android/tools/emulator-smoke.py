#!/usr/bin/env python3
"""Run synthetic upgrade checks on a fresh, explicitly selected Android emulator."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.doview.dictation.debug"
ACTIVITY = "dev.patrickgold.florisboard.app.FlorisAppActivity"
CONFIG_PATH = "files/mods-config.json"
FIXTURE = {
    "format": "dovies-android-mods", "schemaVersion": 1,
    "dictation": {"language": "fr", "enabled": False, "vocabulary": "Synthetic rehearsal marker"},
    "instantActions": {"enabled": False}, "brightnessEnabled": False, "remoteSendEnabled": True,
    "flashlightSeconds": 120, "homeWifiSsid": "test-ssid", "rotationApps": ["local.synthetic"],
}


def verify_settings(expected, actual):
    if isinstance(expected, dict):
        for key, value in expected.items():
            verify_settings(value, actual[key])
    elif actual != expected:
        raise AssertionError("A synthetic setting changed during upgrade")


def system_ui_wait(tree, focus):
    """Recognize only Android's own System UI timeout dialog, never an app dialog."""
    if not re.fullmatch(r"mCurrentFocus=Window\{[a-f0-9]+ u0 Application Not Responding: com\.android\.systemui\}", focus):
        return None
    nodes = [node for node in tree.iter("node") if node.get("package") == "android"
             and node.get("text") == "Wait" and node.get("resource-id") == "android:id/aerr_wait"
             and node.get("enabled") == "true"]
    if len(nodes) != 1:
        return None
    coords = [int(v) for v in re.findall(r"\d+", nodes[0].get("bounds", ""))]
    if len(coords) == 4 and coords[0] < coords[2] and coords[1] < coords[3]:
        return coords
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--tests", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"emulator-[0-9]{4,5}", args.serial):
        parser.error("Select a disposable emulator by serial")

    def adb(*command, data=None):
        return subprocess.run([args.adb, "-s", args.serial, *command], input=data, stdout=subprocess.PIPE,
                              check=True, timeout=150).stdout.decode().strip()

    if adb("shell", "getprop", "ro.kernel.qemu") != "1":
        parser.error("Expected a virtual Android device")
    if PACKAGE in adb("shell", "pm", "list", "packages", PACKAGE):
        parser.error("Use a clean disposable emulator without Android Mods installed")

    def open_app():
        assert "Status: ok" in adb("shell", "am", "start", "-W", "-n", f"{PACKAGE}/{ACTIVITY}")

    def focus_window():
        return next((line.strip() for line in adb("shell", "dumpsys", "window").splitlines()
                     if "mCurrentFocus=" in line), "unknown")

    recoveries = 0

    def lookup(label):
        nonlocal recoveries
        deadline = time.monotonic() + 60
        seen = set()
        while time.monotonic() < deadline:
            path = "/data/local/tmp/mods-ui.xml"
            adb("shell", "rm", "-f", path)
            reply = adb("shell", "uiautomator", "dump", path)
            if "dumped" not in reply.lower():
                time.sleep(1)
                continue
            tree = ET.fromstring(adb("exec-out", "cat", path))
            seen.update(node.get("package", "") for node in tree.iter("node"))
            for node in tree.iter("node"):
                if node.get("package") == PACKAGE and label in (node.get("text"), node.get("content-desc")):
                    return [int(v) for v in re.findall(r"\d+", node.get("bounds"))]
            if os.getenv("RUNNER_ENVIRONMENT") == "github-hosted" and recoveries < 2:
                coords = system_ui_wait(tree, focus_window())
                if coords and system_ui_wait(tree, focus_window()) == coords:
                    left, top, right, bottom = coords
                    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
                    recoveries += 1
                    print("Waited for emulator System UI to recover", flush=True)
            time.sleep(1)
        # The emulator has only the fixed test fixture. Do not capture any screen,
        # user-entered text, settings, credential material, or broad logcat output.
        print("Foreground window", focus_window(), "observed packages", sorted(seen), flush=True)
        raise AssertionError("Missing UI control " + label)

    def tap(label):
        a, b, c, d = lookup(label)
        adb("shell", "input", "tap", str((a + c) // 2), str((b + d) // 2))

    def read():
        return json.loads(adb("exec-out", "run-as", PACKAGE, "cat", CONFIG_PATH))

    assert "Success" in adb("install", args.previous or args.apk)
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "run-as", PACKAGE, "mkdir", "-p", "files")
    adb("shell", "-T", f"run-as {PACKAGE} sh -c 'cat > {CONFIG_PATH}'", data=json.dumps(FIXTURE).encode())
    open_app()
    lookup("Search mods")
    if args.previous:
        assert "Success" in adb("install", "-r", args.apk)
    assert "Success" in adb("install", args.tests)
    result = adb("shell", "am", "instrument", "-w", PACKAGE + ".test/androidx.test.runner.AndroidJUnitRunner")
    print(result)
    assert "OK (" in result and "FAILURES" not in result
    open_app()
    verify_settings(FIXTURE, read())
    tap("Favorite Remote Send")
    tap("Favorites · 1")
    lookup("Remove Remote Send from favorites")
    tap("Disabled")
    lookup("Dictation")
    tap("Enabled")
    lookup("Remote Send")
    tap("All mods")
    tap("Settings")
    lookup("Models & providers")
    tap("Profiles & appearance")
    tap("Dark")
    adb("shell", "input", "keyevent", "BACK")
    tap("Search mods")
    adb("shell", "input", "text", "relay")
    lookup("Remote Send")
    adb("shell", "input", "keyevent", "BACK")
    tap("Remote Send")
    tap("Home dictation")
    lookup("Manage devices")
    adb("shell", "input", "keyevent", "BACK")
    tap("Devices")
    lookup("Devices")
    adb("shell", "am", "force-stop", PACKAGE)
    open_app()
    lookup("Favorites · 1")
    settings = read()
    verify_settings(FIXTURE, settings)
    assert settings["favoriteModIds"] == ["remote-send"] and settings["appearance"] == "dark"
    print("Android settings, search, favorites, appearance and device navigation passed")


if __name__ == "__main__":
    main()
