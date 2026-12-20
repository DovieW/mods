"""Read and publish action definitions. This module never runs an action."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import time

from catalog import SHARED
from state import State

SDK = SHARED / "actions"
sys.path.insert(0, str(SDK / "python"))
import mods_actions as sdk

PUBLISHER = "routines-publisher"
MANAGED = "routines.managed"
PUBLISHED = "routines/published/"
CATEGORIES = "|".join(sdk.PLATFORMS)
PATH = rf"routines/(?:{CATEGORIES})/[a-z][a-z0-9-]{{0,62}}\.json"
PUBLICATION = rf"routines/published/(?:{CATEGORIES})\.json"


def sources(root: Path) -> dict:
    from action_bundle import load
    result = {}
    for platform in sdk.PLATFORMS:
        routines = []
        directory = root / "routines" / platform
        if directory.exists():
            sdk.require(directory.resolve() == directory and directory.is_dir(), "Unsafe routines folder")
            for file in sorted(directory.glob("*.json")):
                sdk.require(file.resolve() == file and file.is_file() and file.stat().st_size <= 262144, "Unsafe routine")
                item = load(file.read_bytes())
                sdk.require(isinstance(item, dict) and item.get("id") == file.stem, "Use the routine ID as its filename")
                routines.append(item)
        result[platform] = sdk.validate(routines, platform)
    return result


def publisher(create):
    """One local signing key. Never replace a missing publisher on a second machine."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    import action_bundle as bundle
    import vault
    if not vault.location(PUBLISHER).exists():
        sdk.require(create, "Publish routine edits from the original publisher.")
        key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        vault.store(PUBLISHER, bundle.encode(key.private_bytes(serialization.Encoding.DER,
                    serialization.PrivateFormat.PKCS8, serialization.NoEncryption())))
    return serialization.load_der_private_key(bundle.decode(vault.read(PUBLISHER)), password=None)


def generate(root: Path):
    """Generate all scopes together inside the reviewed candidate worktree."""
    import action_bundle as bundle
    items = sources(root)
    output = root / PUBLISHED
    sdk.require(output.resolve() == output, "Unsafe publication folder")
    output.mkdir(parents=True, exist_ok=True)
    old = publications(root)
    revision = max(time.time_ns() // 1_000_000, old.get("revision", 0) + 1)
    key = publisher(not old)
    pin = bundle.key_id(bundle.public_bytes(key))
    sdk.require(not old or pin == old["publisher"], "Use the original publisher to update routines.")
    for platform, definitions in items.items():
        raw = bundle.sign(key, platform, revision, list(definitions.values()))
        if platform in ("android", "browser"):
            sdk.require(len(raw) <= 64_000, "Routine bundle exceeds the encrypted delivery limit.")
        bundle.verify(raw, platform, pin)
        (output / (platform + ".json")).write_bytes(raw + b"\n")
    return pin


def publications(root: Path, pin=None):
    import action_bundle as bundle
    batch = {}
    for platform in sdk.PLATFORMS:
        path = root / PUBLISHED / (platform + ".json")
        if not path.exists() and not path.is_symlink():
            continue
        sdk.require(path == path.resolve() and path.is_file() and path.stat().st_size <= bundle.MAX_FILE,
                    "Unsafe routine publication")
        raw = path.read_bytes()
        data = bundle.verify(raw, platform, pin)
        if not batch:
            pin = data["publisher"]
            batch = {"publisher": pin, "revision": data["revision"], "bundles": {}}
        sdk.require(data["revision"] == batch["revision"], "Inconsistent revision")
        batch["bundles"][platform] = raw.decode("utf8").strip()
    sdk.require(not batch or len(batch["bundles"]) == len(sdk.PLATFORMS), "Incomplete publication")
    return batch


def active(state, platform):
    import action_bundle as bundle
    batch = state.get(MANAGED, {})
    if not batch:
        return {}
    data = bundle.verify(batch["bundles"][platform], platform, batch["publisher"])
    sdk.require(batch["revision"] == data["revision"], "Check the active revision")
    return sdk.validate(data["routines"], platform)


def activate(state: State, root: Path, trust=None):
    """The only activation write is a single SQLite transaction after verification."""
    batch = publications(root, trust)
    if not batch:
        return {"status": "no-publisher"}
    with state.transaction() as db:
        row = db.execute("SELECT value FROM preferences WHERE name=?", (MANAGED,)).fetchone()
        previous = json.loads(row[0]) if row else {}
        if previous == batch:
            return {"status": "current", "revision": batch["revision"]}
        if not previous and trust != batch["publisher"]:
            return {"status": "trust-needed", "publisher": batch["publisher"]}
        sdk.require(not previous or previous["publisher"] == batch["publisher"], "Publisher changed. Review before trusting.")
        sdk.require(batch["revision"] > previous.get("revision", 0), "Keep the newer active revision")
        # Validate the final combination before replacing the last working library.
        import action_bundle as bundle
        definitions = bundle.verify(batch["bundles"]["desktop"], "desktop", batch["publisher"])["routines"]
        saved = db.execute("SELECT value FROM preferences WHERE name='routines.local'").fetchone()
        built_in = json.loads((SDK / "examples/clipboard.json").read_bytes())
        if not any(item["id"] == built_in["id"] for item in definitions):
            definitions.append(built_in)
        sdk.validate([*definitions, *(json.loads(saved[0]) if saved else [])], "desktop")
        db.execute("INSERT OR REPLACE INTO preferences VALUES (?,?)", (MANAGED, json.dumps(batch)))
    return {"status": "applied", "publisher": batch["publisher"], "revision": batch["revision"]}


def update_after_config(result, root, publisher=None):
    state = State()
    try:
        result["routines"] = activate(state, root, publisher)
        if result["routines"]["status"] in ("current", "applied"):
            from routine_delivery import send_approved
            result["routines"]["delivery"] = send_approved(state)
    except (ValueError, OSError):
        result["routines"] = {"status": "check-failed", "guidance": "Review mods routines status."}
    return result
