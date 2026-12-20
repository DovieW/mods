"""Local action SDK v1. The host supplies the only operations that can run."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import re
import time
import unicodedata
from threading import Event

HERE = Path(__file__).resolve().parent.parent
CATALOG = {a["id"]: a for a in json.loads((HERE / "catalog.json").read_bytes())["actions"]}
PLATFORMS = ("android", "browser", "desktop", "obsidian")
RESOURCE_TYPES = {"app", "device", "group", "url", "vault", "note"}
RANGES = {"percent": (0, 100), "minutes": (1, 1440), "seconds": (1, 86400)}
TYPES = RESOURCE_TYPES | RANGES.keys() | {"bool"}
NAME = re.compile("[a-z][a-z0-9-]{0,62}")


class Invalid(ValueError):
    pass


class Failed(Exception):
    """Only short machine codes may cross into run history."""
    def __init__(self, code):
        self.code = code if isinstance(code, str) and NAME.fullmatch(code) and code != 'ok' else "failed"
        super().__init__(self.code)


def require(ok, reason):
    if not ok:
        raise Invalid(reason)


def fields(obj, required, optional=()):
    require(isinstance(obj, dict) and set(required) <= obj.keys() <= set(required) | set(optional),
            "Missing or unexpected fields")


def name(value):
    return isinstance(value, str) and NAME.fullmatch(value) is not None


def number(v, low, high):
    return type(v) is int and low <= v <= high


def literal(value, kind):
    if kind == "bool":
        return type(value) is bool
    if kind in RANGES:
        return number(value, *RANGES[kind])
    return kind in RESOURCE_TYPES and name(value)


def check_value(value, kind, types):
    if isinstance(value, dict):
        fields(value, ["result"])
        require(isinstance(value["result"], str) and types.get(value["result"]) == kind,
                "Missing or incompatible result")
    else:
        require(literal(value, kind), f"Expected {kind}")


def validate(routines, platform):
    """Validate all paths, even in unreachable branches, before doing any work."""
    require(platform in PLATFORMS and isinstance(routines, list) and len(routines) <= 100,
            "Invalid platform or routine count")
    index = {}
    for item in routines:
        fields(item, ("id", "name", "version", "platform", "steps"), ("description", "inputs"))
        key = item["id"]
        require(name(key) and key not in index and number(item["version"], 1, 1)
                and item["platform"] == platform, "Invalid, duplicate or incompatible routine")
        for prop, limit in (("name", 80), ("description", 240)):
            if prop in item:
                val = item[prop]
                require(isinstance(val, str) and val.strip() and len(val) <= limit and
                        not any(unicodedata.category(c).startswith("C") or unicodedata.category(c) in ("Zl", "Zp")
                                for c in val),
                        f"{key}: invalid {prop}")
        inputs = item.get("inputs", {})
        require(isinstance(inputs, dict) and all(name(k) and isinstance(v, str) and v in TYPES
                                                for k, v in inputs.items()), f"{key}: invalid inputs")
        index[key] = item

    def walk(steps, types, stack, depth, budget):
        require(depth <= 8 and isinstance(steps, list) and 1 <= len(steps) <= 100, "Invalid steps or nesting")
        for step in steps:
            budget[0] -= 1
            require(budget[0] >= 0, "More than 100 expanded steps")
            require(isinstance(step, dict), "Expected step")
            if "delayMs" in step:
                fields(step, ["delayMs"])
                require(number(step["delayMs"], 1, 15000), "Invalid delay")
                continue
            if "if" in step:
                fields(step, ["if", "then"], ["else"])
                condition = step["if"]
                fields(condition, ["result", "equals"])
                ref = condition["result"]
                require(isinstance(ref, str) and ref in types and literal(condition["equals"], types[ref]),
                        "Invalid condition")
                for branch in ("then", "else"):
                    if branch in step:
                        walk(step[branch], types.copy(), stack, depth + 1, budget)
                continue
            if "call" in step:
                fields(step, ["call"], ["parameters"])
                key = step["call"]
                require(name(key) and key in index and key not in stack, "Unknown or recursive routine")
                child = index[key]
                inputs = child.get("inputs", {})
                walk(child["steps"], {"input." + k: v for k, v in inputs.items()}, stack + [key], depth + 1, budget)
            else:
                fields(step, ["action"], ["parameters", "timeoutMs", "retries", "saveAs", "onError"])
                key = step["action"]
                require(isinstance(key, str) and key in CATALOG and CATALOG[key]["platform"] == platform,
                        "Unknown or incompatible action")
                spec = CATALOG[key]
                inputs = spec["inputs"]
                require(number(step.get("timeoutMs", 15000), 100, 25000) and
                        number(step.get("retries", 0), 0, 2 if spec["retryable"] else 0),
                        "Invalid timeout or unsafe retry")
                require(step.get("onError", "stop") in ("stop", "continue"), "Invalid error policy")
            params = step.get("parameters", {})
            fields(params, inputs)
            for param, kind in inputs.items():
                check_value(params[param], kind, types)
            if "saveAs" in step:
                alias = step["saveAs"]
                require(name(alias) and alias != "input" and alias + ".ok" not in types, "Invalid result name")
                types[alias + ".ok"] = "bool"
                types.update({alias + "." + k: v for k, v in spec["outputs"].items()})
    for item in routines:
        try:
            walk(item["steps"], {"input." + k: v for k, v in item.get("inputs", {}).items()}, [item["id"]], 1, [100])
        except Invalid as exc:
            raise Invalid(f"{item['id']}: {exc}") from exc
    return index


def preview(index, identifier):
    """A flat, data-only description of every possible operation."""
    result = []
    def walk(steps, indent):
        for step in steps:
            if "action" in step:
                result.append({"depth": indent, "title": CATALOG[step["action"]]["title"], **step})
            elif "call" in step:
                child = index[step["call"]]
                result.append({"depth": indent, "title": child["name"], **step})
                walk(child["steps"], indent + 1)
            elif "if" in step:
                result.append({"depth": indent, "title": "If", "if": step["if"]})
                walk(step["then"], indent + 1)
                if "else" in step:
                    result.append({"depth": indent, "title": "Otherwise"})
                    walk(step["else"], indent + 1)
            else:
                result.append({"depth": indent, "title": "Wait", **step})
    walk(index[identifier]["steps"], 0)
    return result


def run(routines, platform, identifier, invoke, *, inputs=None, cancelled=None, context="manual"):
    """invoke(spec, params, remaining_seconds, cancellation_event) returns declared outputs.

    Host adapters check current grants, own cancellation and bound blocking calls.
    A timeout never implies that a side effect should be reissued.
    """
    index = validate(deepcopy(routines), platform)
    require(identifier in index, "Unknown routine")
    inputs = {} if inputs is None else deepcopy(inputs)
    required = index[identifier].get("inputs", {})
    fields(inputs, required)
    require(all(literal(inputs[k], v) for k, v in required.items()), "Invalid inputs")
    cancel = cancelled or Event()
    started = time.monotonic()
    events = []

    def check():
        if cancel.is_set():
            raise Failed("cancelled")

    def value(v, env):
        if not isinstance(v, dict):
            return v
        if v["result"] not in env:
            raise Failed("missing-result")
        return env[v["result"]]

    def execute(steps, env):
        for step in steps:
            check()
            if "delayMs" in step:
                if cancel.wait(step["delayMs"] / 1000):
                    raise Failed("cancelled")
                continue
            if "if" in step:
                cond = step["if"]
                branch = "then" if value({"result": cond["result"]}, env) == cond["equals"] else "else"
                execute(step.get(branch, []), env.copy())
                continue
            params = {k: value(v, env) for k, v in step.get("parameters", {}).items()}
            if "call" in step:
                execute(index[step["call"]]["steps"], {"input." + k: v for k, v in params.items()})
                continue
            spec = CATALOG[step["action"]]
            begin = time.monotonic()
            event = {"action": step["action"], "code": "failed"}
            events.append(event)
            deadline = begin + step.get("timeoutMs", 15000) / 1000
            try:
                if context not in spec["contexts"]:
                    raise Failed("not-allowed")
                for attempt in range(1 + step.get("retries", 0)):
                    check()
                    left = deadline - time.monotonic()
                    if left <= 0:
                        raise Failed("timeout")
                    try:
                        out = invoke(deepcopy(spec), params.copy(), left, cancel)
                    except Failed as error:
                        if error.code == "retryable" and attempt < step.get("retries", 0):
                            cancel.wait(min(.3, left))
                            continue
                        raise
                    check()
                    if time.monotonic() > deadline:
                        raise Failed("timeout")
                    outputs = spec["outputs"]
                    if not isinstance(out, dict) or out.keys() != outputs.keys() or not all(
                            literal(out[k], kind) for k, kind in outputs.items()):
                        raise Failed("invalid-result")
                    event["code"] = "ok"
                    break
            except Exception as exc:
                error = exc if isinstance(exc, Failed) else Failed("failed")
                event["code"] = error.code
                if error.code in ("cancelled", "timeout", "not-allowed") or step.get("onError") != "continue":
                    raise error from None
                out = {}
            finally:
                event["ms"] = int((time.monotonic() - begin) * 1000)
            if "saveAs" in step:
                prefix = step["saveAs"] + "."
                env[prefix + "ok"] = event["code"] == "ok"
                env.update({prefix + k: v for k, v in out.items()})

    try:
        execute(index[identifier]["steps"], {"input." + k: v for k, v in inputs.items()})
        code = "partial" if any(e["code"] != "ok" for e in events) else "ok"
    except Failed as exc:
        code = exc.code
    return {"id": identifier, "code": code, "source": context, "steps": events,
            "ms": int((time.monotonic() - started) * 1000)}
