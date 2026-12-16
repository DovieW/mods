"""One-shot requests from packaged helpers. Credentials and routing stay here."""

import base64
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import accounts
import providers
import tool_provider as tools
from state import State


def audio(state, packet):
    if "account" in packet:
        import speech
        return speech.submit(state,packet)
    if not state.enabled("browser-integration") or not providers.allowed(
        state, "openai", "browser-audio"
    ):
        raise ValueError()
    task = packet["task"]
    model = packet["model"]
    if not re.fullmatch(r"[a-zA-Z0-9][\w.:/-]{0,149}", model):
        raise ValueError()
    if task == "session" and model in tools.LIVE:
        raw = tools.send(
            "openai",
            "/realtime/client_secrets",
            tools.encoded(
                {
                    "expires_after": {"anchor": "created_at", "seconds": 30},
                    "session": {
                        "type": "transcription",
                        "audio": {"input": {"transcription": {"model": model}}},
                    },
                }
            ),
        )
        return {"session": tools.string(raw["value"], 8192)}
    if task == "transcribe":
        mime = {
            "wav": "audio/wav",
            "webm": "audio/webm",
            "ogg": "audio/ogg",
            "mp3": "audio/mpeg",
            "m4a": "audio/mp4",
            "flac": "audio/flac",
        }
        fmt = packet["format"]
        data = base64.b64decode(packet["audio"], validate=True)
        tools.require(0 < len(data) <= 25 * 1024 * 1024)
        route = "/audio/transcriptions"
        body = tools.multipart(
            {"model": model, "response_format": "json"},
            [("file", "audio." + fmt, mime[fmt], data)],
        )
    elif task == "summary" and model == "gpt-6.1-terra":
        data = packet["body"]
        if (
            set(data)
            - {
                "model",
                "instructions",
                "input",
                "store",
                "reasoning",
                "text",
                "max_output_tokens",
            }
            or data["model"] != model
            or data["store"] is not False
            or data["max_output_tokens"] > 2200
            or data["text"]["format"]["name"] != "meeting_notes"
        ):
            raise ValueError()
        tools.string(data["input"], 180000)
        route, body = "/responses", tools.encoded(data)
    else:
        raise ValueError()
    return tools.send("openai", route, body)


def screenshot(state, packet):
    task = packet["task"]
    if task not in ("vision", "ocr", "translation") or not state.enabled(
        "screenshot-tools"
    ):
        raise ValueError()
    row = providers.resolve(state, "screenshot-tools", task, packet["alias"])
    provider = row["provider"]
    body = packet["body"]
    if (
        not providers.allowed(state, provider, "screenshot-tools")
        or body["model"] != row["model"]
        or set(body)
        - {
            "model",
            "input",
            "store",
            "text",
            "tools",
            "reasoning",
            "service_tier",
            "messages",
            "response_format",
            "reasoning_effort",
            "chat_template_kwargs",
        }
    ):
        raise ValueError()
    if body.get("tools") and (
        not row.get("webSearch") or body["tools"] != [{"type": "web_search"}]
    ):
        raise ValueError()
    if row.get("responsesApi"):
        body["store"] = False
    cfg = accounts.load(state)[provider]
    return providers.fetch(row["endpoint"], provider, body, keyless=cfg["keyless"])


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(tools.LIMIT + 1)
        if len(raw) > tools.LIMIT:
            raise ValueError()
        result = {"audio": audio, "screenshot": screenshot}[sys.argv[1]](
            State(), json.loads(raw)
        )
        print(json.dumps(result, allow_nan=False))
    except Exception:
        sys.exit(1)
