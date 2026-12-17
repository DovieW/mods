"""Approved speech routes. Keep account keys in the desktop vault."""

import base64
import json
from urllib.request import Request, build_opener

import accounts
import providers
import vault

LIVE = {
    "assemblyai": "assemblyai-stt-3-7-realtime",
    "deepgram": "nova-3",
    "elevenlabs": "scribe_v3_live",
}
BATCH = {
    "openai": ("gpt-transcribe", "gpt-4o-mini-transcribe"),
    "groq": ("whisper-large-v3", "whisper-large-v3-turbo"),
}
MIME = {
    "wav": "audio/wav",
    "webm": "audio/webm",
    "mp3": "audio/mpeg",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
    "flac": "audio/flac",
}


def session(account, kind):
    # Each provider issues its own short-lived credential. Never proxy an
    # arbitrary request or forward its response body to another application.
    url, method, header, prefix, field = {
        "assemblyai": (
            "https://streaming.assemblyai.com/v3/token?expires_in_seconds=60",
            "GET",
            "Authorization",
            "",
            "token",
        ),
        "deepgram": (
            "https://api.deepgram.com/v1/auth/grant",
            "POST",
            "Authorization",
            "Token ",
            "access_token",
        ),
        "elevenlabs": (
            "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
            "POST",
            "xi-api-key",
            "",
            "token",
        ),
    }[kind]
    key = vault.read(account)
    req = Request(
        url, method=method, headers={header: prefix + key, "Accept": "application/json", "User-Agent": providers.USER_AGENT}
    )
    with build_opener(providers.NoRedirect).open(req, timeout=10) as response:
        value = json.loads(response.read(16384))[field]
    if not isinstance(value, str) or not value or len(value) > 8192 or key in value:
        raise ValueError("Invalid session")
    return value


def choices(state, browser=True):
    if not state.enabled("ai-providers") or (
        browser and not state.enabled("browser-integration")
    ):
        raise ValueError("Enable AI Providers and the selected integration.")
    rows = []
    items = accounts.load(state)
    for alias, entry in providers.catalog(state).items():
        if "transcription" not in entry["tasks"]:
            continue
        account, model = entry["provider"], entry["model"]
        cfg = items[account]
        kind = cfg["kind"]
        if model not in BATCH.get(kind, ()) and model != LIVE.get(kind):
            continue
        if browser and not providers.allowed(state, account, "browser-audio"):
            continue
        if vault.location(account).is_file():
            rows.append(
                dict(
                    alias=alias,
                    account=account,
                    name=cfg["name"],
                    kind=kind,
                    model=model,
                )
            )
    return rows


def status(state, browser=True):
    rows = choices(state, browser)
    try:
        alias = providers.resolve(
            state,
            "browser-audio" if browser else "quick-transcription",
            "transcription",
        )["alias"]
    except ValueError:
        alias = None
    return {
        "ok": True,
        "choices": rows,
        "default": next((row for row in rows if row["alias"] == alias), None),
    }


def selected(state, request, browser=True):
    for choice in choices(state, browser):
        if all(request.get(k) == choice[k] for k in ("account", "model", "kind")):
            return choice
    raise ValueError("Review the selected transcription account and grant.")


def submit(state, packet, *, browser=True):
    import tool_provider as tools

    route = selected(state, packet, browser)
    kind, model, account = route["kind"], route["model"], route["account"]
    if kind in LIVE:
        if packet["task"] != "session":
            raise ValueError("Choose a batch transcription model.")
        return {"session": session(account, kind)}
    fmt = packet["format"]
    data = base64.b64decode(packet["audio"], validate=True)
    if (
        packet["task"] != "transcribe"
        or not 0 < len(data) <= 25 * 1024 * 1024
        or fmt not in MIME
    ):
        raise ValueError("Invalid recording.")
    body = tools.multipart(
        {"model": model, "response_format": "json"},
        [("file", "audio." + fmt, MIME[fmt], data)],
    )
    selected(state, route, browser)
    raw = tools.send(
        account,
        "/audio/transcriptions",
        body,
        tools.BASE[kind] + "/audio/transcriptions",
    )
    return {"text": tools.string(raw["text"], 500000, 0)}
