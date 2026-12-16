"""Desktop history and Kol's optional local process interface."""

import base64
import hashlib
import json
import os
import subprocess
import time
import uuid
from pathlib import Path

from catalog import EXE
from speech import MIME


def executable(name):
    roots = [Path.home() / ".local/bin", Path("/usr/local/bin"), Path("/usr/bin")]
    if os.name == "nt":
        roots = [
            Path(os.environ[k]) / d
            for k in ("LOCALAPPDATA", "ProgramFiles")
            if k in os.environ
            for d in ("Programs/Kol", "Kol")
        ]
    for root in roots:
        file = root / (name + EXE)
        if file.is_file() and os.access(file, os.X_OK):
            return file.resolve()
    raise ValueError("Install Kol with library support to use this destination.")


def kol(**action):
    result = subprocess.run(
        [executable("transcribe"), "meetings", "records"],
        input=json.dumps(action, ensure_ascii=False).encode(),
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=20,
        check=True,
    )
    return json.loads(result.stdout)


def entry(kind, title, text, fmt, original):
    key = str(uuid.uuid4())
    now = int(time.time() * 1000)
    parts = [dict(meeting=key, at=0, seq=1, kind="speech", text=text)]
    data = {}
    if original:
        parts.append(
            dict(
                meeting=key,
                at=0,
                seq=2,
                kind="audio",
                audioFormat=fmt,
                text="Original audio",
                file=str(uuid.uuid4()),
                size=len(original),
            )
        )
        data.update(
            audio=base64.b64encode(original).decode(),
            mime=MIME[fmt],
            sha=hashlib.sha256(original).hexdigest(),
        )
    record = dict(
        id=key,
        started=now,
        ended=now,
        source="microphone",
        workflow=kind,
        title=title[:300],
        profile="desktop",
        archived=False,
        groups=[],
        count=len(parts),
    )
    return dict(id=key, document=dict(record=record, parts=parts), **data)


def local(state, action, **args):
    with state.transaction() as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS speech_library(id TEXT PRIMARY KEY, revision INTEGER, body TEXT, audio BLOB, mime TEXT)"
        )
        if action == "create":
            db.execute(
                "INSERT INTO speech_library VALUES(?,1,?,?,?)",
                (
                    args["id"],
                    json.dumps(args["document"], ensure_ascii=False),
                    base64.b64decode(args.get("audio", ""), validate=True),
                    args.get("mime"),
                ),
            )
            return dict(id=args["id"], revision=1)
        if action == "list":
            q = args.get("search", "").lower()
            return [
                dict(id=k, revision=v, title=t)
                for k, v, t in db.execute(
                    """SELECT id,revision,json_extract(body,'$.record.title')
              FROM speech_library WHERE instr(lower(body),?) ORDER BY rowid DESC LIMIT 50 OFFSET ?""",
                    (q, args.get("offset", 0)),
                )
            ]
        key = args["id"]
        row = db.execute(
            "SELECT revision,body FROM speech_library WHERE id=?", (key,)
        ).fetchone()
        if not row:
            raise ValueError("Missing transcript")
        rev, raw = row
        doc = json.loads(raw)
        if action == "get":
            return dict(**doc, revision=rev)
        if args.get("revision") != rev:
            raise ValueError("Reload to review a newer edit.")
        if action == "delete" and args.get("confirmed") is True:
            db.execute("DELETE FROM speech_library WHERE id=?", (key,))
            return {}
        if action == "edit" and args["title"].strip():
            doc["record"]["title"] = args["title"].strip()
            if "seq" in args:
                part = next(p for p in doc["parts"] if p["seq"] == args["seq"])
                part["text"] = args["text"]
            db.execute(
                "UPDATE speech_library SET body=?,revision=revision+1 WHERE id=?",
                (json.dumps(doc, ensure_ascii=False), key),
            )
            return dict(revision=rev + 1)
        raise ValueError("Invalid operation")
