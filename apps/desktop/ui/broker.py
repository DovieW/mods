"""One-shot, private native host worker. Never expose the companion pipe as a browser action."""
from pathlib import Path
import sys
import json

sys.path.insert(0, str(Path(__file__).resolve().parent))
from providers import browser, allowed
from state import State
import vault


def run(mode, request, state):
    if mode == "relay-access" and request is None and state.enabled("remote-send"):
        return json.loads(vault.read(vault.binding("relay-access", "https://relay.example.invalid")))
    if mode == "browser":
        if type(request) is not dict or type(request.get("protocol")) is not int or request["protocol"] != 1:
            raise ValueError("Invalid protocol.")
        if request.get("action") in ("mods-device-status", "mods-preferences", "mods-routines"):
            from delivery import browser_request
            return browser_request(request, state)
        if request["action"] in ("mods-speech-status","mods-speech-session"):
            import speech
            if request["action"]=="mods-speech-status":
                return speech.status(state)
            route = speech.selected(state,request)
            if route["kind"] not in speech.LIVE:
                raise ValueError()
            return {"ok":True,**speech.submit(state,{**route,"task":"session"})}
        return browser(request, state)
    if (mode == "companion" and request is None and state.enabled("browser-integration")
            and allowed(state, "openai", "browser-audio")):
        return {"available": vault.location("openai").is_file()}
    raise ValueError("No access.")


if __name__ == "__main__":
    if sys.stdin.isatty() or sys.stdout.isatty():
        raise SystemExit(2)
    try:
        answer = run(sys.argv[1], json.loads(sys.stdin.buffer.read(1_048_577)), State())
    except Exception:
        answer = {"ok": False, "code": "desktop_provider_unavailable"}
    print(json.dumps(answer, ensure_ascii=False))
