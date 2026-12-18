"""Scoped preferences for native coding clients. No network access on import."""

from __future__ import annotations
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

TOOLS = ("codex", "opencode", "copilot")
SECRET = re.compile(
    r"token(?!s?$)|password|cookie|credential|secret|api[_-]?key|authorization|header|^env$|proxy",
    re.I,
)
MAPPING = {
    "model": {"codex": "model", "copilot": "model", "opencode": "model"},
    "reasoning": {"codex": "model_reasoning_effort", "copilot": "effortLevel"},
    "theme": {"copilot": "theme", "opencode": "cli.theme/name"},
    "show_reasoning": {"copilot": "showReasoning", "opencode": "cli.session/thinking"},
    "service_tier": {"codex": "service_tier"},
}
START, END = "<!-- mods:begin -->", "<!-- mods:end -->"


def merge(base, layer):
    result = copy.deepcopy(base)
    for k, v in layer.items():
        if isinstance(v, dict) and "$list" in v:
            items = result.get(k, [])
            if v["$list"] == "append":
                result[k] = items + [x for x in v["items"] if x not in items]
            elif v["$list"] == "remove":
                result[k] = [x for x in items if x not in v["items"]]
            else:
                raise ValueError("Invalid list operation")
        elif isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = merge(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def resolve(data, host, tool, presets=(), project=None):
    layers = data["profiles"]
    stack, applied, trace = [], set(), {}
    values = {}

    def visit(name):
        nonlocal values
        if name in stack:
            raise ValueError("Profile cycle: " + " -> ".join(stack + [name]))
        if name in applied:
            return
        stack.append(name)
        layer = layers[name]
        for parent in layer.get("extends", []):
            visit(parent)
        body = {k: v for k, v in layer.items() if k != "extends"}
        values = merge(values, body)
        for group, items in body.items():
            for k in items:
                trace.setdefault(group + "." + k, []).append(name)
        applied.add(name)
        stack.pop()

    for name in [*data.get("base", []), *presets]:
        visit(name)
    for key in (
        "host/" + host,
        "tool/" + tool,
        host + "/" + tool,
        "project/" + project if project else "",
        "session",
    ):
        if key in layers:
            visit(key)
    return values, trace


def safe(value):
    if isinstance(value, dict):
        return {k: safe(v) for k, v in value.items() if not SECRET.search(k)}
    if isinstance(value, list):
        return [safe(x) for x in value]
    if isinstance(value, str) and re.search(
        r"(?i)(https?://[^/ ]+@|bearer |\bsk-|gh[pousr]_|password=)", value
    ):
        return "[private]"
    return value


def atomic(path, content):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def digest(value):
    return hashlib.sha256(value).hexdigest() if value is not None else None


def read(path):
    if path.is_symlink():
        raise ValueError(f"Review link before writing {path}")
    return path.read_bytes() if path.exists() else None


def save(changes, history):
    if not changes:
        return
    revision = history / str(time.time_ns())
    revision.mkdir(parents=True, mode=0o700)
    records = []
    for i, (path, before, after) in enumerate(changes):
        if read(path) != before:
            raise ValueError(f"Changed during preview: {path}")
        if before is not None:
            atomic(revision / str(i), before)
        records.append([str(path), digest(after)])
    atomic(revision / "files.json", json.dumps(records).encode())
    done = []
    try:
        for path, before, after in changes:
            if read(path) != before:
                raise ValueError(f"Concurrent edit: {path}")
            if after is None:
                path.unlink()
            else:
                atomic(path, after)
            done.append((path, before))
    except Exception:
        for path, before in reversed(done):
            atomic(path, before) if before is not None else path.unlink()
        raise


def rollback(history):
    last = max(history.glob("*/files.json"), default=None)
    if not last:
        raise ValueError("No revisions")
    changes = []
    for i, (name, expected) in enumerate(json.loads(last.read_text())):
        path = Path(name)
        before = read(path)
        if digest(before) != expected:
            raise ValueError(f"Newer edits in {name}")
        changes.append((path, before, read(last.parent / str(i))))
    save(changes, history)


def locations(home):
    oc = Path(os.environ.get("XDG_CONFIG_HOME", home / ".config")) / "opencode"
    codex = Path(os.environ.get("CODEX_HOME", home / ".codex"))
    cop = Path(os.environ.get("COPILOT_HOME", home / ".copilot"))
    return {
        "codex": (
            {"": Path(os.getenv("CODEX_CONFIG_FILE", codex / "config.toml"))},
            codex / "AGENTS.md",
        ),
        "opencode": (
            {
                "": oc
                / (
                    "opencode.json"
                    if (oc / "opencode.json").exists()
                    else "opencode.jsonc"
                ),
                "cli": oc / "cli.json",
            },
            oc / "AGENTS.md",
        ),
        "copilot": (
            {"": cop / "settings.json", "mcp": cop / "mcp-config.json"},
            cop / "copilot-instructions.md",
        ),
    }


def split_setting(key):
    # Only a dot in the first path component can select another file.
    # Dots inside a model ID or a nested binding name are literal.
    prefix, sep, rest = key.partition(".")
    return ("", "", key) if "/" in prefix else (prefix, sep, rest)


def edit(obj, key, value):
    parts = key.split("/")
    if any(SECRET.search(p) or not p for p in parts) or safe(value) != value:
        raise ValueError("Refusing private or invalid preference")
    for p in parts[:-1]:
        if p not in obj:
            if value is None:
                return None
            obj[p] = {}
        obj = obj[p]
    leaf = parts[-1]
    old = obj.get(leaf)
    if value is None:
        obj.pop(leaf, None)
    elif old != value:
        obj[leaf] = value
    return old


def instruction_text(old, sections):
    if old.count(START) != old.count(END) or old.count(START) > 1:
        raise ValueError("Invalid managed instructions block")
    text = "\n\n".join(x.strip() for x in sections.values() if x)
    if START in text or END in text:
        raise ValueError("Reserved marker in instructions")
    block = START + "\n" + text + "\n" + END if text else ""
    if START in old:
        a, _, b = old.partition(START)
        if END not in b:
            raise ValueError("Invalid marker order")
        return a + block + b.partition(END)[2]
    return old.rstrip() + "\n\n" + block + "\n" if old.strip() else block + "\n"


def inspect(data, host, home, presets=(), project=None):
    import tomlkit
    import json5

    output, changes = {}, []
    for tool, (paths, guide) in locations(home).items():
        values, trace = resolve(data, host, tool, presets, project)
        native = {}
        unsupported = []
        for key, value in values.get("settings", {}).items():
            target = MAPPING.get(key, {}).get(tool)
            if target:
                if key == "show_reasoning" and tool == "opencode" and value is not None:
                    value = "show" if value else "hide"
                native[target] = value
            else:
                unsupported.append(key)
        native.update(values.get(tool, {}))
        for name in native:
            group, sep, _ = split_setting(name)
            if sep and group not in paths:
                raise ValueError(f"Unknown settings file for {tool}: {group}")
        if safe(native) != native:
            raise ValueError("Sensitive keys must remain local")
        result = output[tool] = dict(
            sources=trace,
            settings={},
            drift={},
            unsupported=unsupported,
            instructions=str(guide),
            executable=shutil.which(tool),
        )
        for prefix, path in paths.items():
            before = read(path)
            raw = (before or b"").decode("utf-8-sig")
            toml = path.suffix == ".toml"
            doc = (
                tomlkit.parse(raw)
                if toml
                else json5.loads(raw or "{}", allow_duplicate_keys=False)
            )
            result["settings"][prefix or "main"] = safe(doc.unwrap() if toml else doc)
            changed = False
            for key, value in native.items():
                group, sep, leaf = split_setting(key)
                if (group if sep else "") != prefix:
                    continue
                old = edit(doc, leaf if sep else key, value)
                if old != value:
                    result["drift"][key] = [safe(old), value]
                    changed = True
            if changed:
                if not toml and re.search(r"(?m)^\s*//|/\*", raw):
                    raise ValueError(f"Review commented JSON before rewriting {path}")
                new = (
                    tomlkit.dumps(doc)
                    if toml
                    else json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
                )
                changes.append((path, before, new.encode()))
        if "instructions" in values:
            before = read(guide)
            new = instruction_text(
                (before or b"").decode(), values["instructions"]
            ).encode()
            if new != before:
                changes.append((guide, before, new))
                result["drift"]["instructions"] = [digest(before), digest(new)]
    return output, changes


def skills(home, project):
    groups = {}
    for root in [home] + ([project] if project else []):
        for d in [
            ".agents",
            ".copilot",
            ".config/opencode",
            ".codex",
            ".claude",
            ".github",
            ".opencode",
        ]:
            for entry in (root / d / "skills").glob("*/SKILL.md"):
                h = hashlib.sha256()
                for p in sorted(entry.parent.rglob("*")):
                    if (
                        p.is_file()
                        and not p.is_symlink()
                        and "__pycache__" not in p.parts
                    ):
                        h.update(
                            str(p.relative_to(entry.parent)).encode()
                            + b"\0"
                            + p.read_bytes()
                        )
                groups.setdefault(entry.parent.name, []).append(
                    dict(path=str(entry), sha256=h.hexdigest())
                )
    return groups


def profile_file():
    return Path(
        os.environ.get("MODS_AI_PROFILES", Path.home() / ".config/mods/agents.json")
    )


def read_manifest(path):
    if not path.exists():
        return {"base": ["shared"], "profiles": {"shared": {}}}
    return json.loads(path.read_text(encoding="utf8"))


def compose(local):
    """Resolve the bundled base without making it part of the editable draft."""
    if "inherits" not in local:
        return local
    if local["inherits"] != "personal":
        raise ValueError("Unknown bundled profile")
    base = json.loads(
        Path(__file__).with_name("personal.json").read_text(encoding="utf8")
    )
    profiles = local["profiles"]
    overlap = profiles.keys() & base["profiles"].keys()
    if overlap:
        raise ValueError(f"Use a distinct override profile for {sorted(overlap)}")
    return {
        **base,
        **local,
        "base": [*base["base"], *local.get("base", [])],
        "profiles": {**base["profiles"], **profiles},
    }


def load(path):
    return compose(read_manifest(path))


def panel():
    from PySide6.QtWidgets import (
        QWidget,
        QVBoxLayout,
        QPushButton,
        QTableWidget,
        QTableWidgetItem,
        QPlainTextEdit,
        QMessageBox,
        QLineEdit,
        QHBoxLayout,
    )

    w = QWidget()
    layout = QVBoxLayout(w)
    host = os.environ.get("MODS_AI_HOST", "local")
    path = profile_file()
    search = QLineEdit()
    search.setPlaceholderText("Filter settings or sources · " + host)
    layout.addWidget(search)
    grid = QTableWidget(0, 4)
    grid.setHorizontalHeaderLabels(["Preference", *TOOLS])
    grid.setEditTriggers(QTableWidget.NoEditTriggers)
    layout.addWidget(grid)
    editor = QPlainTextEdit()
    editor.setPlainText(json.dumps(read_manifest(path), indent=2, ensure_ascii=False))
    layout.addWidget(editor)
    buttons = QHBoxLayout()
    layout.addLayout(buttons)
    original = read(path)

    def refresh(save_draft=False):
        nonlocal original
        try:
            data = compose(json.loads(editor.toPlainText()))
            report, changes = inspect(data, host, Path.home())
            rows = {}
            for column, tool in enumerate(TOOLS, 1):
                info = report[tool]
                for group in ("settings", "drift", "sources"):
                    for key, value in info[group].items():
                        items = value.items() if group == "settings" else [(key, value)]
                        for name, item in items:
                            label = f"{group} · {key + '/' + name if group == 'settings' else name}"
                            rows.setdefault(label, ["—"] * 3)[column - 1] = json.dumps(
                                item, default=str, ensure_ascii=False
                            )
            grid.setRowCount(len(rows))
            for i, (label, cols) in enumerate(sorted(rows.items())):
                for j, v in enumerate([label] + cols):
                    cell = QTableWidgetItem(v)
                    cell.setToolTip(v)
                    grid.setItem(i, j, cell)
            grid.resizeColumnsToContents()
            for j in range(4):
                grid.setColumnWidth(j, min(340, grid.columnWidth(j)))
            if save_draft:
                if original != read(path):
                    raise ValueError(
                        "Profile changed externally. Reopen before editing."
                    )
                details = "\n".join(str(p) for p, _, _ in changes)
                if (
                    QMessageBox.question(
                        w,
                        "Apply reviewed preferences",
                        "Save this profile and apply to " + host + "?\n" + details,
                    )
                    == QMessageBox.Yes
                ):
                    save(
                        [(path, original, editor.toPlainText().encode()), *changes],
                        history_dir(),
                    )
                    original = read(path)
                    refresh()
        except Exception as exc:
            QMessageBox.warning(w, "Review settings", str(exc))

    for label, fn in [
        ("Preview differences", lambda: refresh()),
        ("Apply to this host", lambda: refresh(True)),
    ]:
        button = QPushButton(label)
        button.clicked.connect(fn)
        buttons.addWidget(button)

    if os.environ.get("MODS_AI_TARGETS"):
        from PySide6.QtCore import QProcess

        compare = QPushButton("Compare hosts")
        buttons.addWidget(compare)
        process = QProcess(w)

        def fetch_hosts():
            compare.setEnabled(False)
            process.start(
                sys.executable,
                [str(Path(__file__).resolve()), "compare", "--all", "--json"],
            )

        def render_hosts(*_):
            compare.setEnabled(True)
            try:
                reports = json.loads(bytes(process.readAllStandardOutput()))
                cells = {}
                for name, report in reports.items():
                    if "error" in report:
                        cells[name + " · unavailable"] = [report["error"]] * 3
                        continue
                    for column, tool in enumerate(TOOLS):
                        for group, values in report[tool]["settings"].items():
                            for key, v in values.items():
                                cells.setdefault(f"{name} · {group}/{key}", ["—"] * 3)[
                                    column
                                ] = json.dumps(v, ensure_ascii=False)
                grid.setRowCount(len(cells))
                for i, (key, cols) in enumerate(sorted(cells.items())):
                    for j, text in enumerate([key] + cols):
                        item = QTableWidgetItem(text)
                        item.setToolTip(text)
                        grid.setItem(i, j, item)
                filter_rows(search.text())
            except ValueError:
                QMessageBox.warning(w, "Compare", "Unable to query targets")

        compare.clicked.connect(fetch_hosts)
        process.finished.connect(render_hosts)

    def filter_rows(text):
        for i in range(grid.rowCount()):
            grid.setRowHidden(
                i,
                not any(
                    text.casefold() in grid.item(i, j).text().casefold()
                    for j in range(4)
                ),
            )

    search.textChanged.connect(filter_rows)
    return w


def history_dir():
    return Path.home() / ".local/state/mods/agent-revisions"


def targets(action):
    bridge = os.environ.get("MODS_AI_TRANSPORT")
    if not bridge or not Path(bridge).is_absolute():
        raise ValueError("Configure a local MODS_AI_TRANSPORT executable")
    result = {}
    for name in os.environ.get("MODS_AI_TARGETS", "").split():
        try:
            raw = subprocess.run(
                [bridge, name, action],
                capture_output=True,
                check=True,
                timeout=30,
                encoding="utf-8",
            )
            result[name] = json.loads(raw.stdout)
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            result[name] = {"error": type(exc).__name__}
    if not result:
        raise ValueError("No MODS_AI_TARGETS configured")
    return result


def codex_limits():
    """Return catalog values, not a claim about a session override or API ceiling."""
    run = subprocess.run(
        [shutil.which("codex") or "codex", "debug", "models"],
        capture_output=True,
        encoding="utf-8",
        check=True,
        timeout=20,
    )
    result = {}
    for row in json.loads(run.stdout)["models"]:
        default = row.get("context_window") or row.get("max_context_window")
        percent = row.get("effective_context_window_percent", 95)
        if type(default) is not int or type(percent) is not int:
            continue
        result[row["slug"]] = {
            "default": default,
            "override_max": row.get("max_context_window"),
            "usable_default": default * percent // 100,
            "effective_percent": percent,
            "auto_compact_default": min(
                default * 9 // 10, row.get("auto_compact_token_limit") or default
            ),
        }
    return result


def codex_user_limits(rows, path):
    """Apply the user file to catalog budgets. Project and runtime overrides are separate."""
    import tomlkit

    doc = tomlkit.parse((read(path) or b"").decode("utf-8-sig")).unwrap()
    window = doc.get("model_context_window")
    trigger = doc.get("model_auto_compact_token_limit")
    if not window and not trigger:
        return rows
    for row in rows.values():
        limit = min(window, row["override_max"] or window) if window else row["default"]
        row["configured"] = limit
        row["usable_configured"] = limit * row["effective_percent"] // 100
        row["compact_configured"] = min(limit * 9 // 10, trigger or limit)
    return rows


def print_codex_limits(rows):
    print(
        "Codex · user settings and catalog defaults, excluding session and project overrides"
    )
    print(
        f"{'Model':<30} {'Default':>10} {'Configured':>11} {'Usable':>10} {'Compact':>10} {'Max config':>11}"
    )
    for model, row in sorted(rows.items()):
        fields = [
            row["default"],
            row.get("configured", row["default"]),
            row.get("usable_configured", row["usable_default"]),
            row.get("compact_configured", row["auto_compact_default"]),
            row["override_max"],
        ]
        print(
            f"{model:<30}",
            *(f"{v:>10,}" if v is not None else f"{'—':>10}" for v in fields),
        )
    print(
        "Copilot CLI · use /model to inspect available tiers and /context for session usage."
    )


def copilot_limits():
    """Expose only catalog IDs and numeric limits, never provider settings."""
    import time

    for attempt in range(4):
        if attempt:
            time.sleep(1)
        run = subprocess.run(
            ["opencode", "api", "model.list"],
            capture_output=True,
            encoding="utf-8",
            check=True,
            timeout=15,
        )
        rows = {}
        for model in json.loads(run.stdout)["data"]:
            if model.get("providerID") != "github-copilot":
                continue
            limits = model.get("limit", {})
            rows[model["id"]] = {
                k: limits.get(k)
                for k in ("context", "input", "output")
                if type(limits.get(k)) is int
            }
        if rows:
            return rows
    raise ValueError("No GitHub Copilot models available in the OpenCode catalog")


def print_guide(rows):
    columns = ("Action", "Codex", "OpenCode", "Copilot")
    table = [
        columns,
        *[(k, *(v.get(tool, "—") for tool in TOOLS)) for k, v in rows.items()],
    ]
    widths = [max(map(len, col)) for col in zip(*table)]
    if shutil.get_terminal_size().columns < sum(widths) + 6:
        for row in table[1:]:
            print(row[0])
            for label, value in zip(columns[1:], row[1:]):
                print(f"  {label:<10} {value}")
    else:
        for row in table:
            print("  ".join(v.ljust(n) for v, n in zip(row, widths)).rstrip())
    print(
        "\n* Copilot uses Ctrl+Enter with enhanced terminal keys. OpenCode uses it for a newline."
    )
    print("Ctrl+X then a key is a sequence. Rewinding a turn can also change files.")
    print("Copilot keeps one plain draft and can restore it when the turn ends.")


def menu(argv):
    items = [
        "compare",
        "keys",
        "limits",
        "profiles",
        "edit",
        "preview",
        "apply",
        "skills",
        "instructions",
        "context",
        "settings",
        "agents",
        "commands",
        "mcp",
        "plugins",
        "hooks",
        "permissions",
        "models",
        "projects",
        "doctor",
        "history",
        "rollback",
        "open",
    ]
    if os.getenv("MODS_AI_TARGETS"):
        items.insert(1, "compare hosts")
    cursor = 1
    while True:
        result = subprocess.run(
            [
                "fzf",
                "--no-sort",
                "--prompt=AI Customization › ",
                "--header=Enter select  ·  Esc back",
                "--bind=start:pos(" + str(cursor) + ")",
            ],
            input="\n".join(items),
            stdout=subprocess.PIPE,
            text=True,
        )
        choice = result.stdout.strip()
        if not choice:
            return result.returncode if result.returncode not in (1, 130) else 0
        cursor = items.index(choice) + 1
        try:
            if choice == "compare hosts":
                main(["compare", "--all"])
                input("Enter to return ")
                continue
            if choice == "edit":
                import shlex

                path = profile_file()
                if not path.exists():
                    atomic(path, json.dumps(load(path), indent=2).encode())
                subprocess.run(
                    [*shlex.split(os.environ.get("EDITOR", "vi")), str(path)],
                    check=True,
                )
                continue
            if choice in ("apply", "rollback"):
                if choice == "apply":
                    main(["preview", *argv])
                if input(f"Confirm {choice} on this host [y/N] ").lower() != "y":
                    continue
                main([choice, "--reviewed", *argv])
            else:
                main([choice, *argv])
        except Exception as error:
            print(error, file=sys.stderr)
        input("Enter to return ")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    parser = argparse.ArgumentParser(prog="mods ai-custom")
    parser.add_argument(
        "action",
        nargs="?",
        choices="keys limits compare profiles status preview apply sync skills instructions context settings agents commands mcp plugins hooks permissions models projects doctor history rollback open".split(),
    )
    parser.add_argument(
        "--host",
        default=os.getenv("MODS_AI_HOST", "local"),
        help="Select host overrides on this computer",
    )
    parser.add_argument("--profile", action="append", default=[])
    parser.add_argument("--file", type=Path, default=profile_file())
    parser.add_argument("--project", type=Path)
    for option in ("json", "check", "reviewed", "dry-run"):
        parser.add_argument("--" + option, action="store_true")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--codex", action="store_true", help="Only report Codex limits")
    parser.add_argument("--adopt", nargs=3, metavar=("PROFILE", "TOOL", "NATIVE_KEY"))
    args = parser.parse_args(argv)
    action = args.action
    home = Path.home()
    history = history_dir()
    if args.codex and action != "limits":
        parser.error("--codex requires limits")
    if not action:
        if sys.stdin.isatty() and not args.json:
            return menu(argv)
        action = "status"
    if args.all:
        if action not in ("compare", "skills", "status", "doctor", "context"):
            parser.error("--all is read only")
        answers = targets(action)
        print(json.dumps(answers, indent=None if args.json else 2))
        return int(any("error" in x for x in answers.values()))
    original = read(args.file)
    draft = read_manifest(args.file)
    data = compose(draft)
    if args.adopt:
        if args.project or args.host != os.environ.get("MODS_AI_HOST", "local"):
            parser.error("Adopt from the active host without project overrides")
        name, tool, key = args.adopt
        if name not in draft["profiles"] or tool not in TOOLS:
            parser.error("Select an editable local profile and agent")
        report, _ = inspect(data, args.host, home, args.profile)
        group, sep, leaf = split_setting(key)
        value = report[tool]["settings"][group if sep else "main"]
        for field in (leaf if sep else key).split("/"):
            value = value[field]
        if "[private]" in str(value) or not isinstance(value, (bool, int, str, float)):
            parser.error("Adopt only non-secret scalar values")
        draft["profiles"][name].setdefault(tool, {})[key] = value
        data = compose(draft)
        inspect(data, args.host, home, args.profile)
        if args.reviewed and not args.dry_run and not args.check:
            save(
                [(args.file, original, (json.dumps(draft, indent=2) + "\n").encode())],
                history,
            )
        print(json.dumps({name: {tool: {key: value}}}))
        return 0
    project = args.project.resolve() if args.project else None
    if action == "open":
        from PySide6.QtWidgets import QApplication

        app = QApplication.instance() or QApplication([])
        w = panel()
        w.setWindowTitle("AI Customization · Compare")
        w.resize(1050, 740)
        w.show()
        return app.exec()
    if action == "keys":
        result = data.get("shortcutGuide")
        if not result:
            raise ValueError(
                "No shortcutGuide in this profile. See scripts/personal.json."
            )
        if not args.json:
            print_guide(result)
            return 0
    elif action == "limits" and args.codex:
        result = codex_user_limits(codex_limits(), locations(home)["codex"][0][""])
        if not args.json:
            print_codex_limits(result)
            return 0
    elif action == "limits":
        if not args.json:
            try:
                print_codex_limits(
                    codex_user_limits(codex_limits(), locations(home)["codex"][0][""])
                )
            except (ValueError, OSError, subprocess.SubprocessError, KeyError):
                print("Codex catalog unavailable", file=sys.stderr)
        result = copilot_limits()
        if not args.json:
            print("OpenCode · GitHub Copilot · advertised token limits")
            print(f"{'Model':<32} {'Context':>11} {'Input':>11} {'Output':>11}")
            for model, limits in sorted(result.items()):
                print(
                    f"{model:<32}",
                    *(
                        f"{limits[k]:>11,}" if k in limits else f"{'—':>11}"
                        for k in ("context", "input", "output")
                    ),
                )
            return 0
    elif action == "profiles":
        result = safe(data)
    elif action == "history":
        result = sorted(x.parent.name for x in history.glob("*/files.json"))
    elif action == "rollback":
        if not args.reviewed or args.check or args.dry_run:
            parser.error("Rollback requires --reviewed")
        rollback(history)
        return 0
    elif action == "skills":
        result = skills(home, project)
    else:
        report, changes = inspect(
            data, args.host, home, args.profile, str(project) if project else None
        )
        result = {
            tool: {k: v for k, v in entry.items() if k != "settings"}
            for tool, entry in report.items()
        }
        if action in ("compare", "settings"):
            result = report
        elif action in (
            "agents",
            "commands",
            "mcp",
            "plugins",
            "hooks",
            "permissions",
            "models",
        ):
            result = {
                tool: {
                    g: {k: v for k, v in obj.items() if action.rstrip("s") in k.lower()}
                    for g, obj in entry["settings"].items()
                }
                for tool, entry in report.items()
            }
            for folder in (".codex", ".copilot", ".config/opencode"):
                result[folder] = [p.name for p in (home / folder / action).glob("*")]
        elif action in ("context", "instructions", "projects"):
            result = {
                "user": {
                    k: str(p) for k, (_, p) in locations(home).items() if p.exists()
                },
                "skills": skills(home, project),
                "projectFiles": [],
            }
            if project:
                for folder in [project, *project.parents]:
                    for name in (
                        "AGENTS.md",
                        "AGENTS.override.md",
                        ".github/copilot-instructions.md",
                        "opencode.json",
                        "opencode.jsonc",
                        ".codex/config.toml",
                    ):
                        if (folder / name).is_file():
                            result["projectFiles"].append(str(folder / name))
                    if (folder / ".git").exists():
                        break
        elif action in ("apply", "sync"):
            if not args.check and not args.dry_run:
                if (
                    not args.reviewed
                    or args.project
                    or args.host != os.environ.get("MODS_AI_HOST", "local")
                ):
                    parser.error(
                        "Apply requires --reviewed on the active host without project overrides"
                    )
                save(changes, history)
                result = {"applied": [str(p) for p, _, _ in changes]}
        if args.check and changes:
            print(json.dumps(result, default=str))
            return 2
    print(
        json.dumps(
            result, default=str, indent=None if args.json else 2, ensure_ascii=False
        )
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.exit(str(exc))
