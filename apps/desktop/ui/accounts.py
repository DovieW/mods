"""Local provider instances. Legacy identities remain usable without a migration write."""

from __future__ import annotations
import json
from uuid import uuid4
from urllib.parse import urlsplit

import providers
import vault

LINKS = {
    "assemblyai": "https://www.assemblyai.com/dashboard/api-keys",
    "deepgram": "https://console.deepgram.com/",
    "elevenlabs": "https://elevenlabs.io/app/developers/api-keys",
    "openai": "https://platform.openai.com/api-keys",
    "groq": "https://console.groq.com/keys",
    "together": "https://api.together.ai/settings/api-keys",
    "baseten": "https://app.baseten.co/settings/api_keys",
    "cerebras": "https://cloud.cerebras.ai/platform",
}
TYPES = {
    "assemblyai": "AssemblyAI",
    "deepgram": "Deepgram",
    "elevenlabs": "ElevenLabs",
    "openai": "OpenAI",
    "groq": "Groq",
    "baseten": "Baseten",
    "together": "Together",
    "cerebras": "Cerebras",
    "custom": "OpenAI-compatible",
}
CAPS = {
    "Text": ["general", "fast"],
    "Vision": ["vision", "ocr", "translation"],
    "Transcription": ["transcription"],
    "Images": ["image"],
}
KEY = "provider.instances"


def base_of(row):
    if row["provider"] in {"assemblyai","deepgram","elevenlabs"}:
        return "https://" + urlsplit(row["endpoint"]).netloc
    return (
        row["endpoint"]
        .removesuffix("/chat/completions")
        .removesuffix("/responses")
        .removesuffix("/audio/transcriptions")
    )


def defaults():
    items = {}
    for row in providers.BUILTIN.values():
        kind = row["provider"]
        items.setdefault(
            kind,
            dict(
                name=TYPES[kind],
                kind=kind,
                base=base_of(row),
                protocol="responses" if row.get("responsesApi") else "chat",
                models={},
                keyless=False,
            ),
        )
    return items


def load(state):
    items = defaults()
    for entry in [*state.get("provider.compatible", []), state.get("provider.custom")]:
        if entry:
            row = providers.compatible(**entry)
            base = base_of(row)
            items[row["provider"]] = dict(
                name=base,
                kind="custom",
                base=base,
                protocol="chat",
                models={entry["model"]: ["Text", "Vision"]},
                keyless=(
                    urlsplit(base).hostname in ("localhost", "127.0.0.1", "::1")
                    and not vault.location(row["provider"]).is_file()
                ),
            )
    for key, cfg in state.get(KEY, {}).items():
        if cfg is None:
            items.pop(key, None)
        else:
            if cfg.get("nonce") and key != binding(cfg):
                raise ValueError("Review the provider address.")
            items[key] = cfg
    return items


def binding(cfg):
    return vault.binding(
        "custom", json.dumps([cfg[k] for k in ("nonce", "kind", "base", "protocol")])
    )


def save(state, config, old=None):
    cfg = dict(config)
    cfg["base"] = cfg["base"].strip().rstrip("/")
    base = cfg["base"]
    providers.compatible(base, "test")
    url = urlsplit(base)
    if (
        not cfg["name"].strip()
        or cfg["protocol"] not in ("chat", "responses")
        or (cfg["keyless"] and url.hostname not in ("localhost", "127.0.0.1", "::1"))
        or url.port == 0
        or any(ord(c) < 32 for c in base)
    ):
        raise ValueError(
            "Check the name and address. Only local services can run without a key."
        )
    if cfg["kind"] != "custom":
        preset = defaults()[cfg["kind"]]
        if any(cfg[k] != preset[k] for k in ("base", "protocol")):
            raise ValueError("Choose OpenAI-compatible to change the service address.")
    for model, caps in cfg["models"].items():
        providers.compatible(base, model)
        if not caps or set(caps) - CAPS.keys():
            raise ValueError("Select capabilities for each model.")
    if len(cfg["name"]) > 100 or len(cfg["base"]) > 1024 or len(cfg["models"]) > 100:
        raise ValueError(
            "Use a shorter name or URL and at most 100 models per account."
        )
    records = state.get(KEY, {})
    previous = load(state).get(old)
    if previous and all(previous[k] == cfg[k] for k in ("kind", "base", "protocol")):
        key = old
        if "nonce" in previous:
            cfg["nonce"] = previous["nonce"]
    else:
        cfg["nonce"] = uuid4().hex
        key = binding(cfg)
        if previous:
            records[old] = None
    state.set(KEY, {**records, key: cfg})
    return key


def catalog(state):
    result = {}
    primary = state.get("provider.custom")
    for key, cfg in load(state).items():
        for alias, row in providers.BUILTIN.items():
            if row["provider"] == cfg["kind"]:
                name = alias if key == cfg["kind"] else key + "." + alias
                result[name] = dict(row, alias=name, provider=key)
        for model, caps in cfg["models"].items():
            row = providers.compatible(cfg["base"], model)
            alias = key + "." + vault.binding("model", model)[6:]
            if not cfg.get("nonce") and cfg["kind"] == "custom":
                legacy = next(
                    (
                        x
                        for x in [primary, *state.get("provider.compatible", [])]
                        if x
                        and x["base"].rstrip("/") == cfg["base"]
                        and model == x["model"]
                    ),
                    None,
                )
                if legacy:
                    alias = "custom" if legacy == primary else key
            if cfg["protocol"] == "responses":
                row.update(endpoint=cfg["base"] + "/responses", responsesApi=True)
            result[alias] = dict(
                row, alias=alias, provider=key, tasks=[t for c in caps for t in CAPS[c]]
            )
    return result
