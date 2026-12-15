"""Dispatch user-level KDE integration hooks. No privileged or arbitrary commands."""
import os

from catalog import SCRIPTS, SYSTEM


TELEMETRY = SCRIPTS.parent / "config/power/charge-telemetry/dot-charge-telemetry"
COMMANDS = {
    "dot-charge-telemetry": "battery stats",
    "capture-active-window": "screenshot capture",
    "capture-flameshot": "screenshot capture",
    "capture-full-screen": "screenshot capture",
    "copyq-presentation": "clipboard presentation",
    "dot-charge-ui": "battery schedule",
    "dot-paste-image-path": "clipboard paste-path",
    "dot-safe-keystroke-paste": "clipboard paste",
    "dot-shortcuts": "shortcuts list",
    "dot-traffic": "traffic report",
    "instant-wifi-connect": "connectivity open",
    "krdp-scale": "remote-desktop scaling",
    "krdp-audio": "audio status",
    "nomachine-client": "remote-desktop connect",
    "nomachine-display": "remote-desktop status",
    "nomachine-microphone-guard": "audio status",
    "remote-panel": "remote-desktop status",
}
CLEANUP = {
    "remote-panel": ("deactivate",),
    "krdp-scale": ("release", "restore-if-idle", "deactivate"),
    "nomachine-display": ("disconnect",),
    "krdp-audio": ("reap", "stop"),
    "copyq-presentation": ("stop",),
}


def dispatch(state, args, ensure):
    if SYSTEM != "linux" or not os.geteuid() or not args or args[0] not in COMMANDS:
        raise ValueError("Expected an installed user integration.")
    script, *params = args
    # A previously enabled session must still be able to restore its settings.
    if params[:1] == ["watch"] and script == "dot-traffic":
        raise ValueError("Use the system traffic recorder.")
    if not params or params[0] not in CLEANUP.get(script, ()):
        ensure(state, COMMANDS[script])
    if script == "dot-charge-telemetry" and (not params or params[0] not in ("history", "stats", "export", "report")):
        raise ValueError("The system collector owns that operation.")
    path = TELEMETRY if script == "dot-charge-telemetry" else SCRIPTS / script
    if not path.is_file() or path.is_symlink():
        raise ValueError("Missing packaged integration. Repair Desktop Mods.")
    # Replace the launcher for long-running D-Bus sessions and cancellation.
    os.execv(path, [str(path), *params])
