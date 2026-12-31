"""Desktop Mods command line. Use only declared actions for activation."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys

# Installed Python runs in isolated mode. Import only installed application modules.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import COMPONENTS, ACTIONS, AI, HOST, MODS, SCRIPTS, SYSTEM, VERSION, describe, search
from state import State
from routines import COMMANDS as ROUTINE_COMMANDS

BUILTINS = {
    **ROUTINE_COMMANDS,
    "obsidian": "Inspect or sync a vault with the optional Obsidian Mods CLI",
    "list": "List mods and availability", "search": "Search by name, keyword, setting or action",
    "info": "Inspect a mod by ID", "enable": "Enable a mod", "disable": "Disable a mod",
    "favorite": "Add a favorite, or remove with --remove", "settings": "Open settings or a mod by ID",
    "doctor": "Inspect this installation without changing it", "update": "Check or install a stable update, online or with --archive FILE --version X.Y.Z --revision COMMIT --sha256 DIGEST",
    "config status": "Inspect local configuration", "config history": "List private revisions",
    "config restore": "Restore a reviewed revision as a local edit",
    "config publish": "Validate and publish reviewed private changes", "config sync": "Fetch and fast-forward the private checkout",
    "schema": "Machine-readable command catalog", "completion": "Shell completions for zsh, bash or fish",
    "provider-bridge": "Run one verified provider request via private standard I/O",
}
FLAGS = {"--json", "--dry-run", "--help", "-h"}
GUI_AI = {"open", "skills", "marketplace", "context", "permissions"}


class Unavailable(ValueError):
    pass


def command(args):
    if not args:
        return "home", []
    if args == ["devices"]:
        return "devices list", []
    for size in (2, 1):
        name = " ".join(args[:size])
        if name in ACTIONS or name in BUILTINS:
            return name, args[size:]
    raise ValueError("Unknown action. Use mods help or mods search.")


def schema():
    return {"schema_version": 1, "version": VERSION, "commands": {
        **BUILTINS, **{name: action["name"] for name, (_, action) in ACTIONS.items()}},
        "flags": sorted(FLAGS), "exit_codes": {"success": 0, "unavailable": 1, "invalid": 2, "cancelled": 130},
        "mods": list(MODS.values())}


def help_text(words):
    prefix = " ".join(words)
    if prefix in ACTIONS and prefix.startswith(("devices ", "send ")):
        from delivery import parser
        return "mods " + parser(prefix).format_usage().removeprefix("usage: ").strip()
    return "\n".join(["Dovie's Desktop Mods " + VERSION, "Usage  mods [command] [--json] [--dry-run]", "",
        *[f"  {key:28} {value}" for key, value in schema()["commands"].items() if key.startswith(prefix)],
        "", "Use mods info ID for platform requirements and access.",
        "Examples  mods screenshot edit --file image.png    mods config restore REV --dry-run",
        "          mods send file PATH --device ID --folder ALIAS    mods devices trust --help"])


def completion(shell):
    words = " ".join(sorted({n.split()[0] for n in schema()["commands"]}))
    if shell == "bash":
        return f"complete -W '{words}' mods"
    if shell == "zsh":
        return f"compdef '_arguments \"1:command:({words})\"' mods"
    if shell == "fish":
        return f"complete -c mods -f -a '{words}'"
    raise ValueError("Choose bash, zsh or fish.")


def browser_status():
    name = "com.doview.browser_mods"
    try:
        if SYSTEM == "windows":
            import winreg
            path = Path(winreg.QueryValue(winreg.HKEY_CURRENT_USER, "Software\\Google\\Chrome\\NativeMessagingHosts\\" + name))
        else:
            path = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "google-chrome/NativeMessagingHosts" / (name + ".json")
        data = json.loads(path.read_text(encoding="utf8"))
        executable = Path(data["path"])
        return {"registered": data["name"] == name and executable.is_file() and data["type"] == "stdio",
                "current": executable.resolve() == HOST.resolve(), "origins": len(data["allowed_origins"])}
    except (OSError, ValueError, KeyError, TypeError):
        return {"registered": False, "current": False}


def ensure(state, name):
    if name not in ACTIONS:
        raise ValueError("Unknown action.")
    identity = ACTIONS[name][0]
    if not state.enabled(identity) and name not in ("clipboard cancel", "devices revoke"):
        raise Unavailable("Disabled. Enable " + MODS[identity]["name"] + " first.")
    if SYSTEM not in MODS[identity]["platforms"]:
        raise Unavailable("This action is unavailable on this platform.")


def capture(args):
    result = subprocess.run(args, capture_output=True, timeout=30)
    if result.returncode:
        raise Unavailable("The integration could not complete. Check dependencies with mods doctor.")
    text = result.stdout.decode("utf-8", "replace").strip()
    try:
        return json.loads(text)
    except ValueError:
        return {"report": text}


def execute(args):
    result = subprocess.run(args)
    if result.returncode:
        raise SystemExit(result.returncode)


def config_op(action, args, dry):
    from personal import operate
    if len(args) > (1 if action in ("restore", "publish") else 0):
        raise ValueError("Unexpected configuration arguments.")
    value = args[0] if args else None
    result = operate(action, revision=value, message=value, dry_run=dry)
    if action == "publish" and not dry and result.get("checkout") == "updated":
        # Sync only reviewed checkouts. Pending changes and changed grants block activation.
        result["activation"] = "review with mods ai preview, then mods ai apply"
    return result


def device_action(name, args):
    from delivery import run
    return run(name, args)


def dispatch(name, args, state, dry=False, as_json=False):
    if name.startswith(("actions ", "routines ")):
        from routines import command as routines_command
        return routines_command(name, args, state, dry)
    if name == "schema":
        return schema()
    if name == "completion":
        return completion(" ".join(args))
    if name in ("list", "search"):
        if name == "list" and args:
            raise ValueError("Use mods search QUERY.")
        return [describe(mod, state) for mod in search(" ".join(args))]
    if name in ("info", "enable", "disable", "favorite"):
        remove = name == "favorite" and "--remove" in args
        if remove:
            args.remove("--remove")
        if len(args) != 1 or args[0] not in MODS:
            raise ValueError("Supply an ID from mods list.")
        key = args[0]
        if dry:
            return {"action": name, "target": key, "dry_run": True}
        if name in ("enable", "disable"):
            state.toggle(key, name == "enable")
        if name == "favorite":
            state.move("favorites", key, remove)
        return describe(MODS[key], state)
    if name == "doctor":
        return {"version": VERSION, "platform": SYSTEM, "native_host": browser_status(),
                "runtime": Path(sys.executable).is_file(), "receiver_binary": HOST.is_file(),
                "mods": {key: describe(mod, state)["remediation"] for key, mod in MODS.items()}}
    if name.startswith("config "):
        return config_op(name.split()[1], args, dry)
    if name in ACTIONS:
        ensure(state, name)
    if dry:
        return {"action": name, "dry_run": True}
    if name == "update":
        from updater import command as update_command
        return update_command(args)
    if name.startswith("drag "):
        from window_drag import command as drag_command
        return drag_command(state, name, args)
    if name.startswith("links "):
        from link_routing import command as links_command
        return links_command(state, name, args)
    if name == "browser status":
        return browser_status()
    if name == "android status":
        return {"protocol": "remote-send-v1", "source": "local compatibility data", "device_contacted": False}
    if SYSTEM == "linux" and name == "screenshot capture" and args == ["--edit"]:
        from capture_settings import registered
        if not registered():
            return execute(["/usr/bin/flameshot", "gui"])
    if name in ("home", "settings", "background", "clipboard history") or name.startswith("screenshot ") or name == "ai settings":
        from activation import activate
        return activate(name, args)
    if name.startswith(("devices ", "send ")):
        return device_action(name, args)
    if name.startswith("ai "):
        action = name.split()[1]
        if action in ("providers", "models", "usage"):
            from providers import query
            return query(action, args, state)
        if action in GUI_AI:
            if as_json:
                if action == "context":
                    return capture([sys.executable, AI / "ai-customization", "context-sizes", *args])
                if action in ("skills", "permissions"):
                    status = capture([sys.executable, AI / "ai-customization", "status"])
                    return {key: status[key] for key in (("skills", "skill_sources") if action == "skills" else
                                                         ("mcp", "plugins", "hooks", "plugin_mcp"))}
                if action == "marketplace":
                    return execute([sys.executable, AI / "ai-customization", "marketplace", *args])
            return execute([sys.executable, AI / "ai-customization-window", "--" + action, *args])
        if action == "apply" and "--check" not in args and "--reviewed" not in args:
            raise ValueError("Inspect mods ai preview first and pass --reviewed to apply.")
        return execute([sys.executable, AI / "ai-customization", action, *(a for a in args if a != "--reviewed")])
    if name in ("clipboard paste", "clipboard cancel"):
        if SYSTEM == "windows":
            from windows import paste
            return paste(name == "clipboard cancel")
        sys.path.insert(0, str(COMPONENTS / "safe-keystroke-paste/src"))
        from safe_keystroke_paste.cli import main as skpaste
        raise SystemExit(skpaste(["cancel" if name.endswith("cancel") else "send", *args]))
    if name == "shortcuts image":
        from shortcuts import set_shortcut
        return set_shortcut(state, " ".join(args))
    if name == "shortcuts list" and (as_json or SYSTEM == "windows"):
        return {"image-actions": state.get("shortcut", "Meta+Alt+I"),
                "other": {k: v["shortcuts"] for k, v in MODS.items() if k != "screenshot-tools" and v["shortcuts"]}}
    if name in ("battery stats", "battery report"):
        from linux_bridge import TELEMETRY
        return capture([TELEMETRY, name.split()[1], *(["--json"] if name == "battery stats" else []), *args])
    scripts = {
        "shortcuts list": ["dot-shortcuts"], "clipboard paste-path": ["dot-paste-image-path"],
        "clipboard presentation": ["copyq-presentation", *(args or ["status"])],
        "connectivity open": ["instant-wifi-connect"], "traffic report": ["dot-traffic", "--json", *args],
        "battery schedule": ["dot-charge-ui"], "battery status": ["/usr/local/bin/dot-charge", "status", "--json"],
        "remote-desktop status": ["remote-panel", "status"], "remote-desktop connect": ["nomachine-client"],
        "remote-desktop scaling": ["krdp-scale", "status"],
        "audio status": ["/usr/bin/wpctl", "status"], "audio settings": ["/usr/bin/systemsettings", "kcm_pulseaudio"],
    }
    if name not in scripts:
        raise ValueError("Unknown action.")
    script, *params = scripts[name]
    argv = [SCRIPTS / script, *params]
    if name.endswith((" status", " report")):
        return capture(argv)
    return execute(argv)


def write(value, as_json=False):
    if value is None:
        return
    if as_json:
        print(json.dumps(value, ensure_ascii=False))
    elif isinstance(value, str):
        print(value)
    elif isinstance(value, list) and all(isinstance(row, dict) and {"enabled", "available", "description"} <= row.keys() for row in value):
        for row in value:
            status = "unavailable" if not row["available"] else "on" if row["enabled"] else "off"
            print(f"{row['id']:24} {status:12} {row['name']}  ·  {row['description']}")
    else:
        print(json.dumps(value, ensure_ascii=False, indent=2))


def obsidian(argv):
    # The selected vault is input data. Never load a CLI from the working tree.
    cli = Path.home() / ".local/lib/obsidian-mods/cli.cjs"
    if not cli.is_file():
        raise Unavailable("Install the optional Obsidian Mods CLI in ~/.local/lib/obsidian-mods.")
    search = os.pathsep.join(p for p in os.get_exec_path() if os.path.isabs(p))
    executable = shutil.which("node", path=search)
    if not executable or not os.path.isabs(executable):
        raise Unavailable("Install Node.js 24 or later to use Obsidian Mods.")
    return execute([executable, cli, *argv])


def main(argv):
    os.environ["MODS_PYTHON"] = sys.executable
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    os.environ["PYTHONUTF8"] = "1"
    if os.name != "nt":
        os.umask(0o077)
    as_json = "--json" in argv
    args = [arg for arg in argv if arg not in FLAGS]
    try:
        if argv[:1] == ["ai-custom"]:
            return execute([sys.executable, AI / "agent_profiles.py", *argv[1:]])
        if args[:1] == ["ai"] and "--wsl" in args:
            if SYSTEM != "windows":
                raise ValueError("Select WSL only on a Windows host.")
            import re
            position = argv.index("--wsl")
            distro = argv[position + 1] if len(argv) > position + 1 else ""
            if not re.fullmatch("[A-Za-z0-9][A-Za-z0-9._-]{0,127}", distro):
                raise ValueError("Supply the WSL distribution name.")
            return execute(["wsl.exe", "--distribution", distro, "--exec", "mods",
                            *argv[:position], *argv[position + 2:]])
        if args[:1] == ["obsidian"]:
            index = argv.index("obsidian")
            return obsidian([*argv[:index], *argv[index + 1:]])
        state = State()
        if argv == ["provider-bridge", "--stdio"]:
            from tool_provider import main as operation
            return operation(state)
        if args == ["_can-restart"]:
            from activation import contact
            return 0 if contact({"action": "can-restart", "args": []}) else 1
        if argv[:1] == ["_linux"]:
            from linux_bridge import dispatch as hook
            return hook(state, argv[1:], ensure)
        if args and args[0] == "_skpaste":
            if SYSTEM != "windows":
                ensure(state, "clipboard cancel" if "cancel" in argv[1:] else "clipboard paste")
                sys.path.insert(0, str(COMPONENTS / "safe-keystroke-paste/src"))
                from safe_keystroke_paste.cli import main as skpaste
                return skpaste(argv[1:])
            from windows import paste
            return paste("cancel" in argv[1:])
        if args and args[0] == "_ai":
            ensure(state, "ai status")
            if argv[1:2] in (["apply"], ["install"]) and "--check" not in argv and "--reviewed" not in argv:
                raise ValueError("Inspect mods ai preview first and pass --reviewed to apply.")
            return execute([sys.executable, AI / "ai-customization", *(a for a in argv[1:] if a != "--reviewed")])
        elif args and args[0] == "_ocr":
            ensure(state, "screenshot actions")
            from providers import engine, environment, screenshot_arguments
            arguments = screenshot_arguments(state, argv[1:])
            os.environ.update(environment(state, "vision" if arguments[:1] in (["ask"],["compare"]) else "ocr"))
            return execute([*engine(), *arguments])
        if args and args[0] == "help" or "--help" in argv or "-h" in argv:
            write(schema() if as_json else help_text(args[1:] if args and args[0] == "help" else args), as_json)
            return 0
        if args == ["--version"]:
            write({"version": VERSION} if as_json else VERSION, as_json)
            return 0
        state = State()
        if args == ["--background"]:
            name, params = "background", []
        else:
            name, params = command(args)
        result = dispatch(name, params, state, "--dry-run" in argv, as_json)
        if as_json and result is None and not name.startswith("ai "):
            result = {"ok": True, "action": name}
        write(result, as_json or name == "schema")
        if name == "routines run" and not "--dry-run" in argv:
            return {"ok": 0, "cancelled": 130}.get(result["code"], 1)
        return 0
    except (ValueError, OSError, subprocess.SubprocessError, sqlite3.Error, ImportError) as exc:
        code = 2 if isinstance(exc, ValueError) and not isinstance(exc, Unavailable) else 1
        detail = str(exc) if isinstance(exc, ValueError) and not isinstance(exc, json.JSONDecodeError) else (
            "Integration unavailable. Check mods doctor. (" + type(exc).__name__ + ")")
        if as_json:
            write({"error": {"code": code, "message": detail}}, True)
        else:
            print("Mods • " + detail, file=sys.stderr)
        return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
