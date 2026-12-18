"""Independent tool v1. One bounded, typed operation; no arbitrary proxying."""

from __future__ import annotations

import base64
import json
import math
import re
import secrets
import sys
from urllib.error import HTTPError
from urllib.request import Request, build_opener

import accounts
import providers
import tool_identity
import vault
import speech as streaming

LIMIT = 40 * 1024 * 1024
LIVE = ("gpt-live-transcribe", "gpt-realtime-whisper")
AUDIO = {
    **{kind: (model,) for kind, model in streaming.LIVE.items()},
    "openai": ("gpt-transcribe", *LIVE),
    "groq": ("whisper-large-v3-turbo", "whisper-large-v3"),
}
TEXT = {
    "openai": (
        "gpt-6-luna",
        "gpt-6.1-terra",
        "gpt-6.2-sol",
        "gpt-6.2-astra",
        "gpt-6.3-astra",
    ),
    "groq": ("openai/gpt-oss-20b", "llama-3.3-70b-versatile"),
}
IMAGES = (
    "gpt-image-2.6-flare",
    "gpt-image-2.6-sunburst",
    "gpt-image-2.5-flare",
    "gpt-image-2.5-sunburst",
    "gpt-image-2",
)
TASKS = {
    "kol": {"transcribe": AUDIO, "text": TEXT},
    "imagegen": {"image": {"openai": IMAGES}},
}
BASE = {"openai": "https://api.openai.com/v1", "groq": "https://api.groq.com/openai/v1"}


class Rejected(ValueError):
    pass


def require(ok, code="invalid_request"):
    if not ok:
        raise Rejected(code)


def string(value, limit, minimum=1):
    require(isinstance(value, str) and minimum <= len(value.encode("utf8")) <= limit)
    return value


def multipart(values, files):
    boundary = secrets.token_hex(24)
    body = bytearray()
    for key, value in values.items():
        if not isinstance(value, str):
            value = json.dumps(value)
        body.extend(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        )
    for key, name, mime, contents in files:
        body.extend(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; filename="{name}"\r\n'.encode()
        )
        body.extend(f"Content-Type: {mime}\r\n\r\n".encode())
        body.extend(contents)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    return bytes(body), "multipart/form-data; boundary=" + boundary


def encoded(payload):
    return json.dumps(payload, ensure_ascii=False).encode(), "application/json"


def speech(provider, model, data):
    require(set(data) == {"format", "audio", "language", "prompt"})
    fmt = string(data["format"], 3)
    require(fmt in ("mp3", "wav"))
    audio = base64.b64decode(string(data["audio"], LIMIT), validate=True)
    require(0 < len(audio) <= 25 * 1024 * 1024)
    if fmt == "wav":
        require(audio[:4] == b"RIFF" and audio[8:12] == b"WAVE")
    else:
        require(
            audio[:3] == b"ID3"
            or (len(audio) > 1 and audio[0] == 255 and audio[1] & 224 == 224)
        )
    language = string(data["language"], 16)
    prompt = string(data["prompt"], 16384, 0)
    require(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9-]*", language))
    fields = {"model": model}
    require(model not in LIVE)
    fields["response_format"] = "verbose_json" if provider == "groq" else "json"
    if language != "auto":
        fields["languages[]" if model == "gpt-transcribe" else "language"] = language
    if prompt:
        fields["prompt"] = prompt
    mime = "audio/wav" if fmt == "wav" else "audio/mpeg"
    return "/audio/transcriptions", multipart(
        fields, [("file", "audio." + fmt, mime, audio)]
    )


def writing(provider, model, data):
    require(
        set(data) == {"instructions", "input"}
        or (
            provider == "openai"
            and set(data)
            <= {"instructions", "input", "service_tier", "effort", "stream"}
        )
    )
    instructions = string(data["instructions"], 16384)
    content = string(data["input"], 2 * 1024 * 1024)
    if provider == "openai":
        require(type(data.get("stream", False)) is bool)
        tier = data.get("service_tier", "default")
        require(
            tier in ("default", "fast")
            or (tier == "flex" and model == "gpt-6-luna")
            or (tier == "ultrafast" and model in ("gpt-6.2-sol", "gpt-6.2-astra"))
        )
        simple = model in ("gpt-6-luna", "gpt-6.1-terra")
        effort = data.get("effort", "none" if simple else "low")
        require(
            effort in ("low", "medium", "high", "xhigh", "max")
            or (simple and effort == "none")
        )
        return "/responses", encoded(
            {
                "model": model,
                "instructions": instructions,
                "input": content,
                "store": False,
                "stream": data.get("stream", False),
                "service_tier": tier,
                "reasoning": {"effort": effort},
                "text": {"verbosity": "low"},
            }
        )
    return "/chat/completions", encoded(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": instructions},
                {"role": "user", "content": content},
            ],
        }
    )


def image_file(key, index, payload):
    data = base64.b64decode(string(payload, LIMIT), validate=True)
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = "png"
    elif key == "image[]" and data.startswith(b"\xff\xd8\xff"):
        ext = "jpeg"
    elif key == "image[]" and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        ext = "webp"
    else:
        raise Rejected("invalid_request")
    return key, f"reference-{index}.{ext}", "image/" + ext, data


def image_options(settings):
    choices = {
        "quality": ("auto", "low", "medium", "high", "xhigh", "max"),
        "background": ("auto", "transparent", "opaque"),
        "output_format": ("png", "jpeg", "webp", "gif", "svg"),
        "moderation": ("auto", "low"),
        "complexity": ("low", "medium", "high"),
    }
    numbers = {
        "output_compression": (0, 100),
        "frame_count": (2, 16),
        "frame_duration_ms": (20, 2000),
    }
    for name, value in settings.items():
        if name in choices:
            require(value in choices[name])
        elif name in numbers:
            low, high = numbers[name]
            require(type(value) is int and low <= value <= high)
        elif name == "size":
            if value == "auto":
                continue
            require(re.fullmatch(r"[1-9]\d{1,3}x[1-9]\d{1,3}", string(value, 9)))
            w, h = map(int, value.split("x"))
            require(max(w, h) <= 3840 and w * h <= 8294400 and not (w % 16 or h % 16))
        else:
            raise Rejected("unsupported_option")


def image(provider, model, data):
    require(set(data) == {"prompt", "settings", "references", "mask", "markup"})
    prompt = string(data["prompt"], 128000)
    settings = data["settings"]
    refs = data["references"]
    require(isinstance(settings, dict) and isinstance(refs, list) and len(refs) <= 16)
    image_options(settings)
    payload = {"model": model, "prompt": prompt, "n": 1, **settings}
    require(not (data["mask"] and data["markup"]))
    files = [image_file("image[]", i, value) for i, value in enumerate(refs)]
    for name in ("mask", "markup"):
        if data[name] is not None:
            require(refs)
            files.append(image_file(name, name, data[name]))
    if files:
        return "/images/edits", multipart(payload, files)
    return "/images/generations", encoded(payload)


def stream_response(response):
    size = 0
    while size <= LIMIT:
        line = response.readline(LIMIT - size + 1)
        size += len(line)
        require(line and size <= LIMIT, "unconfirmed")
        if not line.startswith(b"data:"):
            continue
        event = json.loads(line[5:])
        kind = event["type"]
        if kind == "response.output_text.delta":
            data = json.dumps(
                {"delta": string(event["delta"], LIMIT, 0)}, separators=(",", ":")
            ).encode()
            sys.stdout.buffer.write(b"@" + data + b"\n")
            sys.stdout.buffer.flush()
        elif kind == "response.completed":
            require(event["response"].get("status") == "completed", "unconfirmed")
            return event["response"]
        elif kind in ("error", "response.failed", "response.incomplete"):
            raise Rejected("unconfirmed")
    raise Rejected("unconfirmed")


def send(provider, suffix, body, endpoint=None, *, keyless=False):
    payload, content_type = body
    streaming = suffix == "/responses" and json.loads(payload).get("stream")
    request = Request(
        endpoint or BASE[provider] + suffix,
        data=payload,
        headers={
            "User-Agent": providers.USER_AGENT,
            "Accept": "text/event-stream" if streaming else "application/json",
            "Content-Type": content_type,
            **({} if keyless else {"Authorization": "Bearer " + vault.read(provider)}),
        },
    )
    try:
        with build_opener(providers.NoRedirect).open(request, timeout=480) as response:
            if streaming:
                return stream_response(response)
            raw = response.read(LIMIT + 1)
    except HTTPError as error:
        if error.code in (400, 401, 403, 404, 413, 422, 429):
            raise Rejected("provider_" + str(error.code)) from None
        raise Rejected("unconfirmed") from None
    require(len(raw) <= LIMIT, "unconfirmed")
    return json.loads(raw)


def result(task, provider, raw, fallback_format="png"):
    require(
        isinstance(raw, dict)
        and raw.get("error") is None
        and raw.get("status", "completed") == "completed",
        "unconfirmed",
    )
    usage = {
        k: v
        for k, v in (raw.get("usage") or {}).items()
        if k
        in (
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "prompt_tokens",
            "completion_tokens",
            "seconds",
            "duration",
        )
        and type(v) in (int, float)
        and math.isfinite(v)
    }
    if task == "image":
        images = raw["data"]
        require(isinstance(images, list) and len(images) == 1, "unconfirmed")
        data = string(images[0]["b64_json"], LIMIT)
        base64.b64decode(data, validate=True)
        fmt = raw.get("output_format", fallback_format)
        require(fmt in ("png", "webp", "jpeg", "svg", "gif"), "unconfirmed")
        return {"image": data, "format": fmt, "usage": usage}
    if task == "transcribe":
        segments = []
        for s in raw.get("segments") or []:
            item = {"text": string(s["text"], 500000, 0)}
            if isinstance(s.get("speaker"), str):
                item["speaker"] = s["speaker"][:200]
            for key in ("start", "end"):
                if type(s.get(key)) in (int, float) and math.isfinite(s[key]):
                    item[key] = s[key]
            segments.append(item)
        return {
            "text": string(raw["text"], 2000000, 0),
            "segments": segments,
            "usage": usage,
        }
    if provider == "openai":
        require(
            all(
                m.get("status", "completed") == "completed"
                for m in raw["output"]
                if m.get("type") == "message"
            ),
            "unconfirmed",
        )
        text = "\n".join(
            part["text"]
            for message in raw["output"]
            if message.get("type") == "message"
            for part in message.get("content", [])
            if part.get("type") == "output_text"
        )
    else:
        require(raw["choices"][0].get("finish_reason") == "stop", "unconfirmed")
        text = raw["choices"][0]["message"]["content"]
    return {"text": string(text, 2000000), "usage": usage}


def choices(client, cfg):
    tasks = {
        task: list(options.get(cfg["kind"], ()))
        for task, options in TASKS[client].items()
    }
    for name, caps in cfg["models"].items():
        for task, cap in (
            ("text", "Text"),
            ("image", "Images"),
            ("transcribe", "Transcription"),
        ):
            if task in tasks and cap in caps and name not in tasks[task]:
                tasks[task].append(name)
    return {k: v for k, v in tasks.items() if v}


def legacy_accounts(items):
    # Older Kol verifies the address hash. Never guess between two accounts at one address.
    grouped = {}
    for key, cfg in items.items():
        if cfg["kind"] == "custom":
            grouped.setdefault(vault.binding("custom", cfg["base"]), []).append(key)
    return {alias: keys[0] for alias, keys in grouped.items() if len(keys) == 1}


def task_permitted(state, client, key, pin, task):
    return (
        tool_identity.admitted(state, client, key, pin)
        and state.get(f"grant.tasks.{client}.{key}", {}).get(task, True) is True
    )


def status(state, client, pin, version=1):
    tasks = TASKS[client]
    available = {}
    defaults = {}
    for task, options in tasks.items():
        for provider, models in options.items():
            if version == 1 and provider in streaming.LIVE:
                continue
            permitted = tool_identity.admitted(state, client, provider, pin)
            available.setdefault(
                provider,
                {
                    "granted": permitted,
                    "configured": permitted and vault.location(provider).is_file(),
                    "models": {},
                },
            )["models"][task] = models
        if task == "image":
            value = state.get("ai.override.imagegen.image") or IMAGES[0]
            if value in IMAGES:
                defaults[task] = {"provider": "openai", "model": value}
        else:
            try:
                entry = providers.resolve(
                    state, client, "transcription" if task == "transcribe" else "fast"
                )
                if entry["model"] in options.get(
                    accounts.load(state).get(entry["provider"], {}).get("kind"), ()
                ):
                    defaults[task] = {
                        "provider": entry["provider"],
                        "model": entry["model"],
                    }
            except ValueError:
                pass
    items = accounts.load(state)
    available = {k: v for k, v in available.items() if k in items}
    for key, cfg in items.items():
        if not tool_identity.admitted(state, client, key, pin):
            continue
        models = {
            k: v
            for k, v in choices(client, cfg).items()
            if task_permitted(state, client, key, pin, k)
        }
        output_key = key
        if version == 1:
            if not key.startswith("custom-") or client != "kol" or "text" not in models:
                continue
            output_key = vault.binding("custom", cfg["base"])
            if legacy_accounts(items).get(output_key) != key:
                continue
            models = {"text": models["text"]}
        if models:
            info = {
                "granted": True,
                "configured": cfg["keyless"] or vault.location(key).is_file(),
                "models": models,
            }
            if version == 2:
                info.update(
                    name=cfg["name"], protocol=cfg["protocol"], kind=cfg["kind"]
                )
            elif key.startswith("custom-"):
                info["base"] = cfg["base"]
            available[output_key] = info
    for key, info in available.items():
        if info["granted"] and key in items:
            info["models"] = {
                k: v
                for k, v in info["models"].items()
                if task_permitted(state, client, key, pin, k)
            }
            if not info["models"]:
                info["granted"] = False
    if (
        version == 1
        and defaults.get("transcribe", {}).get("provider") in streaming.LIVE
    ):
        defaults.pop("transcribe")
    return {"providers": available, "defaults": defaults}


def dispatch(request, state, peer):
    client, pin = peer
    require(
        type(request) is dict
        and type(request.get("v")) is int
        and request["v"] in (1, 2)
        and request.get("client") == client
        and client in TASKS,
        "unrecognized_client",
    )
    if request.get("op") == "status" and set(request) == {"v", "client", "op"}:
        return status(state, client, pin, request["v"])
    require(set(request) == {"v", "client", "op", "provider", "model", "data"})
    task, provider, model = request["op"], request["provider"], request["model"]
    require(all(isinstance(key, str) for key in (task, provider, model)))
    items = accounts.load(state)
    if request["v"] == 1 and provider.startswith("custom-"):
        require(
            client == "kol" and task == "text" and provider in legacy_accounts(items),
            "unsupported_selection",
        )
        provider = legacy_accounts(items)[provider]
    cfg = items.get(provider)
    require(
        cfg and model in choices(client, cfg).get(task, ()), "unsupported_selection"
    )
    kind = cfg["kind"]

    require(task_permitted(state, client, provider, pin, task), "access_denied")
    require(cfg["keyless"] or vault.location(provider).is_file(), "unconfigured")
    require(
        task != "transcribe" or model not in LIVE or kind == "openai",
        "unsupported_selection",
    )
    if kind in streaming.LIVE:
        require(
            request["v"] == 2
            and task == "transcribe"
            and model == streaming.LIVE[kind]
            and request["data"] == {}
        )
        require(task_permitted(state, client, provider, pin, task), "access_denied")
        try:
            return {"session": streaming.session(provider, kind)}
        except Exception:
            raise Rejected("unconfirmed") from None
    response_kind = kind
    require(isinstance(request["data"], dict))
    try:
        if task == "transcribe" and model in LIVE:
            require(not request["data"])
            route = "/realtime/client_secrets"
            body = encoded(
                {
                    "expires_after": {"anchor": "created_at", "seconds": 30},
                    "session": {
                        "type": "transcription",
                        "audio": {
                            "input": {
                                "transcription": {"model": model},
                                "turn_detection": None,
                            }
                        },
                    },
                }
            )
        elif (
            task == "text"
            and cfg["protocol"] == "responses"
            and (kind != "openai" or model not in TEXT["openai"])
        ):
            data = request["data"]
            require(set(data) == {"instructions", "input"})
            route, body = (
                "/responses",
                encoded(
                    {
                        "model": model,
                        "instructions": string(data["instructions"], 16384),
                        "input": string(data["input"], 2 * 1024 * 1024),
                        "store": False,
                    }
                ),
            )
            response_kind = "openai"
        else:
            route, body = {"transcribe": speech, "text": writing, "image": image}[task](
                kind, model, request["data"]
            )
    except Rejected:
        raise
    except (TypeError, KeyError, ValueError):
        raise Rejected("invalid_request") from None
    # Recheck immediately before dispatch. The client might have been
    # revoked while decoding large references.
    require(task_permitted(state, client, provider, pin, task), "access_denied")
    try:
        if provider in BASE:
            raw = send(provider, route, body)
        else:
            raw = send(
                provider,
                route,
                body,
                cfg["base"] + route,
                **({"keyless": True} if cfg["keyless"] else {}),
            )
    except Rejected:
        raise
    except Exception:
        raise Rejected("unconfirmed") from None
    try:
        if task == "transcribe" and model in LIVE:
            return {"session": string(raw["value"], 8192)}
        return result(
            task,
            response_kind,
            raw,
            request["data"].get("settings", {}).get("output_format", "png"),
        )
    except Exception:
        raise Rejected("unconfirmed") from None


def identify_client(state):
    # Avoid hashing a large transcribe executable on every request once the
    # user has switched all Kol approvals to installation grants.
    legacy = any(
        isinstance(entry, dict) and "sha256" in entry
        for key in accounts.load(state)
        if isinstance(grants := state.get(f"grant.kol.{key}"), list)
        for entry in grants
    )
    return tool_identity.caller(include_build=legacy)


def main(state):
    if sys.stdin.isatty() or sys.stdout.isatty():
        return 2
    version = 1
    try:
        peer = identify_client(state)
        packet = sys.stdin.buffer.read(LIMIT + 1)
        require(len(packet) <= LIMIT, "request_too_large")
        request = json.loads(packet)
        if isinstance(request, dict) and request.get("v") == 2:
            version = 2
        data = dispatch(request, state, peer)
        answer = {"v": version, "ok": True, "data": data}
    except Rejected as error:
        answer = {"v": version, "ok": False, "code": str(error)}
    except Exception:
        answer = {"v": version, "ok": False, "code": "unavailable"}
    try:
        payload = json.dumps(
            answer, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf8")
    except (ValueError, TypeError):
        payload = b""
    if not payload or len(payload) + 1 > LIMIT:
        payload = b'{"v":1,"ok":false,"code":"unconfirmed"}'
    sys.stdout.buffer.write(payload + b"\n")
    return 0
