"""Device-local task defaults and explicit, feature-scoped provider access."""

from __future__ import annotations
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener

from catalog import DESKTOP, EXE, SHARED, VERSION
import vault

# Identify this client on discovery and inference alike. Some providers
# reject urllib's generic default before checking the account.
USER_AGENT = f"Desktop-Mods/{VERSION}"
CATALOG = json.loads(
    (SHARED / "capabilities/providers.json").read_text(encoding="utf8")
)
BUILTIN = {item["alias"]: item for item in CATALOG["models"]}
TASKS = {
    "general": "General assistance",
    "fast": "Quick answers",
    "vision": "Image questions",
    "ocr": "Extract text",
    "translation": "Translate",
    "transcription": "Transcription",
}
FEATURES = {
    "screenshot-tools": "Screenshot Tools",
    "browser-text": "Browser Mods · Text",
    "browser-forms": "Browser Mods · Form Fill",
    "browser-audio": "Browser Mods · Meeting and voice tools",
    "kol": "Kol · Audio and text",
    "imagegen": "ImageGen · Images",
}


def engine():
    path = DESKTOP / ("screenshot-tools" + EXE)
    if path.is_file():
        return [path]
    path = DESKTOP / "mods/screenshot-tools/dist/luna-ocr"
    if path.is_file():
        return [path]
    installed = Path.home() / ".local/lib/desktop-mods/current/screenshot-tools"
    if os.name != "nt" and installed.is_file() and os.access(installed, os.X_OK):
        return [installed.resolve()]
    raise ValueError("Install the Screenshot Tools engine with Desktop Mods.")


def compatible(base, model):
    url = urlsplit(base)
    if (
        not url.hostname
        or url.username is not None
        or url.password is not None
        or url.query
        or url.fragment
        or any(ch.isspace() or ch == "\\" for ch in base)
        or not (
            url.scheme == "https"
            or url.scheme == "http"
            and url.hostname in ("localhost", "127.0.0.1", "::1")
        )
    ):
        raise ValueError(
            "Use a secure provider base URL or a local loopback HTTP service."
        )
    if not re.fullmatch(r"[\w.:-][\w./:-]{0,160}", model):
        raise ValueError("Enter a valid model ID.")
    base = base.rstrip("/")
    return {
        "alias": "custom",
        "provider": vault.binding("custom", base),
        "model": model,
        "endpoint": base + "/chat/completions",
        "schemaMode": "json",
        "reasoningChoices": ["default"],
        "tasks": ["general", "fast", "vision", "translation", "ocr"],
    }


def catalog(state):
    from accounts import catalog as entries

    return entries(state)


def legacy():
    path = (
        Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
        / "luna-ocr/config.json"
    )
    if not path.exists():
        return {}
    config = json.loads(path.read_text(encoding="utf8"))
    if not isinstance(config, dict):
        raise ValueError("Review your saved screenshot model settings.")
    return config


def resolve(state, feature=None, task="general", explicit=None, profile=None):
    entries = catalog(state)
    prior = legacy()
    chosen = [
        explicit,
        state.get(f"ai.override.{feature}.{task}") if feature else None,
        state.get(
            f"ai.profile.{profile or state.get('ai.profile', 'personal')}.{task}"
        ),
        state.get("ai.default." + task),
        prior.get("model") if feature == "screenshot-tools" else None,
        CATALOG["defaults"].get(task),
        "luna",
    ]
    choice = next(item for item in chosen if item)
    if choice not in entries or task not in entries[choice]["tasks"]:
        raise ValueError(
            "Review the saved model selection before submitting a request."
        )
    return {
        **entries[choice],
        "settings": state.get(
            f"ai.options.{feature}.{task}.{choice}",
            prior.get("models", {}).get(choice, {}),
        ),
    }


def allowed(state, provider, feature):
    if feature in ("kol", "imagegen"):
        from tool_identity import admitted

        return admitted(state, feature, provider)
    return (
        feature in FEATURES
        and state.enabled("ai-providers")
        and state.get(f"grant.{feature}.{provider}", False) is True
    )


def authorize(state, provider, feature):
    if feature in ("kol", "imagegen"):
        # Granting an external application always requires pinning its executable.
        return allowed(state, provider, feature)
    if allowed(state, provider, feature):
        return True
    if feature not in FEATURES or not state.enabled("ai-providers"):
        return False
    from PySide6.QtWidgets import QMessageBox

    answer = QMessageBox.question(
        None,
        "Allow provider access?",
        f"Allow {FEATURES[feature]} to send selected content to {provider} on this computer? "
        "You can revoke this permission in AI Providers.",
        defaultButton=QMessageBox.StandardButton.No,
    )
    if answer != QMessageBox.StandardButton.Yes:
        return False
    state.set(f"grant.{feature}.{provider}", True)
    return True


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(url, provider, data=None, *, keyless=False):
    body = json.dumps(data).encode() if data is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": USER_AGENT}
    if keyless:
        pass
    elif vault.location(provider).is_file():
        headers["Authorization"] = "Bearer " + vault.read(provider)
    else:
        raise ValueError("Set a local provider credential first.")
    request = Request(url, data=body, headers=headers)
    with build_opener(NoRedirect).open(request, timeout=35) as response:
        raw = response.read(4_000_001)
    if len(raw) > 4_000_000:
        raise ValueError("Provider response too large.")
    return json.loads(raw)


def discover(model):
    base = (
        model["endpoint"].removesuffix("/chat/completions").removesuffix("/responses")
    )
    data = fetch(
        base + "/models", model["provider"], keyless=model.get("keyless", False)
    )["data"]
    return sorted(
        item["id"]
        for item in data
        if isinstance(item.get("id"), str) and len(item["id"]) <= 160
    )


def query(action, args, state):
    from accounts import load

    if action == "usage":
        data = subprocess.run(
            [*engine(), "usage", "--json"], check=True, capture_output=True, timeout=10
        )
        return {
            "screenshots": json.loads(data.stdout),
            "browser": state.get("ai.usage", {}),
        }
    if action == "providers":
        items = load(state)
        return {
            "providers": [
                {
                    "id": name,
                    "configured": items[name]["keyless"]
                    or vault.location(name).is_file(),
                    "grants": [
                        identity
                        for identity in FEATURES
                        if allowed(state, name, identity)
                    ],
                }
                for name in sorted(items)
            ]
        }
    if args[:1] == ["--discover"] and len(args) == 2:
        entry = resolve(state, explicit=args[1])
        return {
            "models": discover(
                dict(entry, keyless=load(state)[entry["provider"]]["keyless"])
            )
        }
    return {
        "models": list(catalog(state).values()),
        "defaults": {task: resolve(state, task=task)["alias"] for task in TASKS},
    }


def environment(state, task="ocr", aliases=None):
    cfg = state.get("provider.custom")
    result = {
        "MODS_PYTHON": sys.executable,
        "MODS_SCREENSHOT_BRIDGE": str(Path(__file__).with_name("screenshot_bridge.py")),
    }
    result["MODS_SCREENSHOT_TASK"] = task
    result["MODS_SCREENSHOT_MODELS"] = json.dumps(
        {
            alias: dict(
                row,
                settings=state.get(f"ai.options.screenshot-tools.{task}.{alias}", {}),
            )
            for alias, row in catalog(state).items()
            if task in row["tasks"] and (aliases is None or alias in aliases)
        }
    )
    if cfg:
        result["MODS_CUSTOM_MODEL"] = json.dumps(compatible(cfg["base"], cfg["model"]))
    return result


def browser(request, state):
    """Native host can submit text to a selected local profile. It never receives a credential."""
    if not state.enabled("browser-integration") or not state.enabled("ai-providers"):
        raise ValueError("Integration disabled.")
    if request.get("action") == "mods-form-decisions":
        if not allowed(state, "openai", "browser-forms"):
            raise ValueError("Form Fill access declined.")
        from form_decisions import classify

        return classify(request, fetch)
    from accounts import load

    items = load(state)

    def configured(key):
        return items[key]["keyless"] or vault.location(key).is_file()

    def selections():
        return [
            row
            for row in catalog(state).values()
            if "general" in row["tasks"]
            and allowed(state, row["provider"], "browser-text")
            and configured(row["provider"])
        ]

    if request.get("selection"):
        req = dict(request)
        selection = req.pop("selection")
        entry = next((row for row in selections() if row["alias"] == selection), None)
        if not entry:
            raise ValueError("Renew the selected model.")
        model = resolve(state, "browser-text", explicit=selection)
        options = req.pop("options", {})
        if (
            not isinstance(options, dict)
            or set(options) - {"reasoning", "serviceTier"}
            or (
                "reasoning" in options
                and options["reasoning"] not in model["reasoningChoices"]
            )
            or (
                "serviceTier" in options
                and options["serviceTier"] not in model.get("serviceTiers", [])
            )
            or "instructions" not in req
        ):
            raise ValueError("Invalid model options.")
        model["settings"] = {**model["settings"], **options}
        request = req
    else:
        model = resolve(state, feature="browser-text")
    provider = model["provider"]
    granted = allowed(state, provider, "browser-text")
    if request in (
        {"action": "mods-provider-status", "protocol": 1},
        {"action": "mods-provider-status", "protocol": 1, "choices": True},
    ):
        result = {
            "ok": True,
            "model": model["model"],
            "provider": provider,
            "allowed": granted,
            "configured": configured(provider),
        }
        if request.get("choices"):
            result["choices"] = [
                dict(
                    provider=r["provider"],
                    model=r["model"],
                    name=items[r["provider"]]["name"],
                    selection=r["alias"],
                    reasoning=r["reasoningChoices"] if r.get("responsesApi") else [],
                    tiers=r.get("serviceTiers", []),
                )
                for r in selections()
            ]
        return result
    basic = {"action", "protocol", "text"}
    pinned = basic | {"provider", "model", "instructions"}
    if (
        not granted
        or set(request) not in (basic, pinned)
        or request["action"] != "mods-provider-text"
        or request["protocol"] != 1
        or not isinstance(request["text"], str)
        or not 0 < len(request["text"]) <= 96000
    ):
        raise ValueError("Provider access declined.")
    if set(request) == pinned and (
        request["provider"] != provider
        or request["model"] != model["model"]
        or not isinstance(request["instructions"], str)
        or not 1 <= len(request["instructions"]) <= 4096
    ):
        raise ValueError("Review the current Desktop text model.")
    instructions = request.get("instructions")
    options = model["settings"]
    payload = {"model": model["model"]}
    if model.get("responsesApi"):
        payload.update({"input": request["text"], "store": False})
        if instructions:
            payload.update({"instructions": instructions, "max_output_tokens": 4096})
        if "reasoning" in options and options["reasoning"] in model["reasoningChoices"]:
            payload["reasoning"] = {"effort": options["reasoning"]}
        if options.get("serviceTier") in model.get("serviceTiers", []):
            payload["service_tier"] = options["serviceTier"]
    else:
        payload["messages"] = [{"role": "user", "content": request["text"]}]
        if instructions:
            payload["messages"].insert(0, {"role": "system", "content": instructions})
    result = fetch(
        model["endpoint"], provider, payload, keyless=items[provider]["keyless"]
    )
    if model.get("responsesApi"):
        text = "\n".join(
            part["text"]
            for item in result["output"]
            if item.get("type") == "message"
            for part in item["content"]
            if part.get("type") == "output_text"
        )
    else:
        text = result["choices"][0]["message"]["content"]
    if not isinstance(text, str) or not text or len(text.encode()) > 500000:
        raise ValueError("Invalid provider response.")
    usage = result.get("usage") or {}
    prior = state.get("ai.usage", {})
    key = model["alias"]
    totals = prior.get(key, {"calls": 0, "input": 0, "output": 0})
    totals["calls"] += 1
    for name, other in (("input", "prompt"), ("output", "completion")):
        value = usage.get(name + "_tokens", usage.get(other + "_tokens", 0))
        if type(value) is int and value >= 0:
            totals[name] += value
    if "inputPerMillion" in model:
        totals["estimated_cost"] = (
            totals["input"] * model["inputPerMillion"]
            + totals["output"] * model["outputPerMillion"]
        ) / 1_000_000
    state.set("ai.usage", {**prior, key: totals})
    return {"ok": True, "text": text}


def ProviderWindow(state):
    from provider_window import Providers

    return Providers(state)


def screenshot_arguments(state, arguments, approve=None):
    """Resolve the legacy shortcut using the same models and grants as the palette."""
    if arguments[:1] not in (["capture"], ["extract"], ["ask"], ["compare"]):
        return arguments
    if not state.enabled("ai-providers"):
        raise ValueError("Enable AI Providers first.")
    args = list(arguments)
    compare = args[0] == "compare"
    option = "--models" if compare else "--model"
    raw = None
    if option in args:
        index = args.index(option)
        if args.count(option) != 1 or index + 1 >= len(args) or not args[index + 1]:
            raise ValueError("Supply a model selection once.")
        raw = args[index + 1]
    if compare:
        names = (
            raw.split(",")
            if raw
            else [k for k, row in BUILTIN.items() if "vision" in row["tasks"]]
        )
        if not names or not all(names):
            raise ValueError("Supply a list of model aliases.")
    else:
        names = [raw]
    task = "vision" if compare or args[0] == "ask" else "ocr"
    choices = [resolve(state, "screenshot-tools", task, alias) for alias in names]
    if raw is None:
        args.extend([option, ",".join(item["alias"] for item in choices)])
    app = None
    for provider in dict.fromkeys(item["provider"] for item in choices):
        if allowed(state, provider, "screenshot-tools"):
            continue
        if approve is None:
            if os.name != "nt" and not (
                os.getenv("WAYLAND_DISPLAY") or os.getenv("DISPLAY")
            ):
                raise ValueError("Allow Screenshot Tools access in AI Providers first.")
            from PySide6.QtWidgets import QApplication

            app = QApplication.instance() or QApplication(["Screenshot Tools"])
        if not (approve or authorize)(state, provider, "screenshot-tools"):
            raise ValueError("Screenshot Tools access declined.")
    return args
