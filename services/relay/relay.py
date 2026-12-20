"""Bounded ciphertext mailbox for Remote Send v1."""
import argparse
import asyncio
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import time
import uuid
from pathlib import Path

from aiohttp import web

VERSION = "0.2.0"
CHUNK = 4 * 1024 * 1024
MAX_BYTES = 1 << 30
DAY = 86400
RESULTS = {"received", "copied", "saved", "paste_requested", "failed", "outcome_unknown"}
ACTIONS = {"copy": "copied", "save": "saved", "paste": "paste_requested"}
ACTIVE = ("uploading", "queued", "received")
TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


def fail(status, error):
    kind = {400: web.HTTPBadRequest, 401: web.HTTPUnauthorized, 404: web.HTTPNotFound,
            409: web.HTTPConflict, 507: web.HTTPInsufficientStorage}[status]
    raise kind(text=json.dumps({"error": error}), content_type="application/json")


def identifier(value):
    try:
        parsed = uuid.UUID(value)
        if parsed.version == 4 and str(parsed) == value:
            return value
    except (ValueError, TypeError, AttributeError):
        pass
    fail(400, "invalid_id")


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def decode(value, maximum):
    if not isinstance(value, str) or len(value) > (maximum * 4 + 2) // 3:
        fail(400, "invalid_encoding")
    try:
        result = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
        if base64.urlsafe_b64encode(result).decode().rstrip("=") == value:
            return result
    except ValueError:
        pass
    fail(400, "invalid_encoding")


async def body(request):
    if request.content_length is None or request.content_length > 128 * 1024:
        fail(400, "invalid_control_size")
    try:
        value = await request.json()
        if isinstance(value, dict):
            return value
    except (ValueError, UnicodeError):
        pass
    fail(400, "invalid_json")


class Relay:
    def __init__(self, root, quota):
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.payloads = root / "chunks"
        self.payloads.mkdir(exist_ok=True, mode=0o700)
        self.quota = quota
        self.db = sqlite3.connect(root / "queue.db", isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.clients = {}
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires INTEGER);
            CREATE TABLE IF NOT EXISTS receivers(id TEXT PRIMARY KEY, hash TEXT UNIQUE, name TEXT,
                session TEXT, seen INTEGER DEFAULT 0, folders TEXT DEFAULT '[]');
            CREATE TABLE IF NOT EXISTS pairs(id TEXT PRIMARY KEY, receiver TEXT, hash TEXT UNIQUE,
                expires INTEGER, active INTEGER DEFAULT 0, revoked INTEGER DEFAULT 0, mode TEXT DEFAULT 'auto');
            CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY, pair TEXT, receiver TEXT,
                action TEXT, bytes INTEGER, manifest TEXT, paste_session TEXT, state TEXT,
                touched INTEGER, expires INTEGER, committed INTEGER, signature TEXT);
            CREATE TABLE IF NOT EXISTS preferences(pair TEXT PRIMARY KEY, id TEXT NOT NULL,
                ciphertext TEXT NOT NULL, expires INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS inbox ON transfers(receiver,state,committed);
        """)
        if "mode" not in {row["name"] for row in self.db.execute("PRAGMA table_info(pairs)")}:
            self.db.execute("ALTER TABLE pairs ADD COLUMN mode TEXT DEFAULT 'auto'")

    def one(self, query, *args):
        return self.db.execute(query, args).fetchone()

    def bearer(self, request):
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if not TOKEN.fullmatch(token):
            fail(401, "unauthorized")
        return token_digest(token)

    def receiver(self, request):
        found = self.one("SELECT * FROM receivers WHERE hash=?", self.bearer(request))
        if found is None:
            fail(401, "unauthorized")
        return found

    def pair(self, request, pending=False):
        found = self.one("SELECT * FROM pairs WHERE hash=? AND revoked=0", self.bearer(request))
        if found is None or not found["active"] and (not pending or found["expires"] <= time.time()):
            fail(401, "unauthorized")
        return found

    def transfer(self, request, role):
        digest = self.bearer(request)
        row = self.one("""SELECT t.* FROM transfers t JOIN receivers r ON r.id=t.receiver
            JOIN pairs p ON p.id=t.pair WHERE t.id=? AND p.revoked=0 AND (
            (? != 'sender' AND r.hash=?) OR (? != 'receiver' AND p.active=1 AND p.hash=?))""",
            identifier(request.match_info["id"]), role, digest, role, digest)
        if row is None:
            fail(404, "transfer_missing")
        return row

    def parts(self, row):
        folder = self.payloads / row["id"]
        return sorted(int(item.name) for item in folder.iterdir() if item.name.isdecimal()) if folder.exists() else []

    def status(self, row):
        result = {key: row[key] for key in ("id", "action", "bytes", "manifest", "paste_session", "state", "signature")}
        result.update(pair_id=row["pair"], parts=self.parts(row))
        return web.json_response(result)

    def notify(self, receiver_id):
        for client in self.clients.get(receiver_id, set()):
            if not client.full():
                client.put_nowait(None)

    def cleanup(self):
        now = int(time.time())
        invalid = self.db.execute("""SELECT t.id FROM transfers t JOIN receivers r ON r.id=t.receiver
            WHERE t.state IN ('uploading','queued','received') AND
            (t.expires<=? OR (t.action='paste' AND (r.session IS NOT t.paste_session OR r.seen<=?)))""", (now, now - 45))
        for row in list(invalid):
            self.finish(row["id"], "expired")
        self.db.execute("DELETE FROM invites WHERE expires<=?", (now,))
        self.db.execute("DELETE FROM preferences WHERE expires<=? OR pair IN (SELECT id FROM pairs WHERE revoked=1) OR pair IN (SELECT 'routines:'||id FROM pairs WHERE revoked=1)", (now,))
        self.db.execute("DELETE FROM transfers WHERE state NOT IN ('uploading','queued','received') AND touched<?", (now - 2 * DAY,))

    def finish(self, transfer_id, state, signature=None):
        self.db.execute("UPDATE transfers SET state=?,signature=?,touched=? WHERE id=?",
                        (state, signature, int(time.time()), transfer_id))
        shutil.rmtree(self.payloads / transfer_id, ignore_errors=True)

    async def enroll(self, request):
        data = await body(request)
        digest = self.bearer(request)
        name = data.get("name")
        if not isinstance(name, str) or not 1 <= len(name) <= 100:
            fail(400, "invalid_name")
        receiver_id, token = str(uuid.uuid4()), secrets.token_urlsafe(32)
        with self.db:
            if not self.db.execute("DELETE FROM invites WHERE hash=? AND expires>?", (digest, time.time())).rowcount:
                fail(401, "unauthorized")
            self.db.execute("INSERT INTO receivers(id,hash,name) VALUES(?,?,?)", (receiver_id, token_digest(token), name))
        return web.json_response({"receiver_id": receiver_id, "token": token})

    async def new_pair(self, request):
        receiver = self.receiver(request)
        pair_id, token = str(uuid.uuid4()), secrets.token_urlsafe(32)
        expires = int(time.time()) + 300
        self.db.execute("INSERT INTO pairs(id,receiver,hash,expires) VALUES(?,?,?,?)",
                        (pair_id, receiver["id"], token_digest(token), expires))
        return web.json_response({"pair_id": pair_id, "token": token, "expires_at": expires})

    async def list_pairs(self, request):
        found = self.db.execute("SELECT id,active,expires,mode FROM pairs WHERE receiver=? AND revoked=0",
                                (self.receiver(request)["id"],))
        return web.json_response({"pairs": [dict(row) for row in found]})

    async def revoke(self, request):
        pair_id = identifier(request.match_info["pair"])
        receiver_id = self.receiver(request)["id"]
        return self.drop_pair(pair_id, receiver_id)

    async def disconnect(self, request):
        pair = self.pair(request)
        return self.drop_pair(pair["id"], pair["receiver"])

    def drop_pair(self, pair_id, receiver_id):
        if not self.db.execute("UPDATE pairs SET revoked=1 WHERE id=? AND receiver=?", (pair_id, receiver_id)).rowcount:
            fail(404, "pair_missing")
        for row in list(self.db.execute("SELECT id FROM transfers WHERE pair=? AND state IN ('uploading','queued','received')", (pair_id,))):
            self.finish(row["id"], "canceled")
        self.db.execute("DELETE FROM preferences WHERE pair=? OR pair=?", (pair_id, "routines:" + pair_id))
        self.notify(receiver_id)
        return web.json_response({"revoked": True})

    async def claim(self, request):
        pair = self.pair(request, pending=True)
        self.db.execute("UPDATE pairs SET active=1 WHERE id=?", (pair["id"],))
        return web.json_response({"pair_id": pair["id"]})

    async def delivery(self, request):
        data = await body(request)
        pair = self.pair(request)
        mode = data.get("mode")
        if mode not in ("auto", "websocket", "polling"):
            fail(400, "invalid_mode")
        self.db.execute("UPDATE pairs SET mode=? WHERE id=?", (mode, pair["id"]))
        self.notify(pair["receiver"])
        return web.json_response({"mode": mode})

    async def presence(self, request):
        data = await body(request)
        receiver = self.receiver(request)
        session = data.get("session")
        if session is not None:
            identifier(session)
        folders = data.get("folders")
        if not isinstance(folders, list) or len(folders) > 32 or any(not isinstance(f, str) or not 1 <= len(f) <= 100 for f in folders):
            fail(400, "invalid_folders")
        self.cleanup()
        self.db.execute("UPDATE receivers SET session=?,seen=?,folders=? WHERE id=?",
                        (session, int(time.time()), json.dumps(folders), receiver["id"]))
        self.cleanup()
        return web.json_response({"ok": True})

    async def capabilities(self, request):
        receiver = self.one("SELECT * FROM receivers WHERE id=?", self.pair(request)["receiver"])
        online = receiver["seen"] > time.time() - 45
        return web.json_response({"name": receiver["name"], "online": online, "can_queue": True,
                                  "session": receiver["session"] if online else None, "folders": json.loads(receiver["folders"])})

    async def create(self, request):
        data = await body(request)
        pair = self.pair(request)
        transfer_id = identifier(data.get("id"))
        action, size, payload, session = (data.get(k) for k in ("action", "bytes", "manifest", "paste_session"))
        if not isinstance(action, str) or action not in ACTIONS or type(size) is not int or not 0 <= size <= MAX_BYTES:
            fail(400, "invalid_transfer")
        if len(decode(payload, 64 * 1024)) < 16:
            fail(400, "invalid_manifest")
        if action == "paste":
            identifier(session)
        elif session is not None:
            fail(400, "unexpected_session")
        self.cleanup()
        existing = self.one("SELECT * FROM transfers WHERE id=?", transfer_id)
        if existing:
            if tuple(existing[k] for k in ("pair", "action", "bytes", "manifest", "paste_session")) != (pair["id"], action, size, payload, session):
                fail(409, "id_exists")
            return self.status(existing)
        if action == "paste":
            receiver = self.one("SELECT session,seen FROM receivers WHERE id=?", pair["receiver"])
            if receiver["session"] != session or receiver["seen"] <= time.time() - 45:
                fail(409, "receiver_unavailable")
        reserved = self.reserved()
        if reserved + size + ((size + CHUNK - 1) // CHUNK) * 16 > self.quota:
            fail(507, "spool_full")
        now = int(time.time())
        self.db.execute("INSERT INTO transfers VALUES(?,?,?,?,?,?,?,'uploading',?,?,NULL,NULL)",
                        (transfer_id, pair["id"], pair["receiver"], action, size, payload, session, now, now + DAY))
        return self.status(self.one("SELECT * FROM transfers WHERE id=?", transfer_id))

    def index(self, request, row):
        value = request.match_info["index"]
        if not value.isascii() or not value.isdecimal() or len(value) > 3:
            fail(400, "invalid_chunk")
        index = int(value)
        if str(index) != value or not 1 <= index <= (row["bytes"] + CHUNK - 1) // CHUNK:
            fail(400, "invalid_chunk")
        return index

    async def upload(self, request):
        row = self.transfer(request, "sender")
        index = self.index(request, row)
        length = min(CHUNK, row["bytes"] - (index - 1) * CHUNK) + 16
        if request.content_length != length:
            fail(400, "invalid_chunk_length")
        contents = await request.read()
        self.cleanup()
        row = self.transfer(request, "sender")
        if row["state"] != "uploading":
            fail(409, row["state"])
        folder = self.payloads / row["id"]
        folder.mkdir(exist_ok=True)
        destination = folder / str(index)
        if destination.exists():
            if destination.read_bytes() != contents:
                fail(409, "immutable_chunk")
        else:
            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as temporary:
                try:
                    temporary.write(contents)
                    temporary.flush()
                    os.fsync(temporary.fileno())
                    os.replace(temporary.name, destination)
                finally:
                    Path(temporary.name).unlink(missing_ok=True)
        now = int(time.time())
        self.db.execute("UPDATE transfers SET touched=?,expires=? WHERE id=?", (now, now + DAY, row["id"]))
        return web.json_response({"part": index})

    async def complete(self, request):
        self.cleanup()
        row = self.transfer(request, "sender")
        if row["state"] == "uploading":
            if len(self.parts(row)) != (row["bytes"] + CHUNK - 1) // CHUNK:
                fail(409, "incomplete_transfer")
            now = int(time.time())
            self.db.execute("UPDATE transfers SET state='queued',touched=?,committed=?,expires=? WHERE id=?",
                            (now, now, now + (60 if row["action"] == "paste" else DAY), row["id"]))
            self.notify(row["receiver"])
        return self.status(self.transfer(request, "sender"))

    async def get_status(self, request):
        self.cleanup()
        return self.status(self.transfer(request, "either"))

    async def download(self, request):
        self.cleanup()
        row = self.transfer(request, "receiver")
        index = self.index(request, row)
        if row["state"] not in {"queued", "received"}:
            fail(409, row["state"])
        return web.FileResponse(self.payloads / row["id"] / str(index))

    async def cancel(self, request):
        row = self.transfer(request, "sender")
        if row["state"] in ("uploading", "queued"):
            self.finish(row["id"], "canceled")
            self.notify(row["receiver"])
        return self.status(self.transfer(request, "sender"))

    async def result(self, request):
        data = await body(request)
        self.cleanup()
        row = self.transfer(request, "receiver")
        state, signature = data.get("state"), data.get("signature")
        if not isinstance(state, str) or state not in RESULTS or len(decode(signature, 32)) != 32:
            fail(400, "invalid_result")
        if state not in ("received", "failed", "outcome_unknown", ACTIONS[row["action"]]):
            fail(409, "incompatible_result")
        if row["state"] == state and row["signature"] == signature:
            return self.status(row)
        if row["state"] not in {"queued", "received"} or row["state"] == "queued" and state not in {"received", "failed"}:
            fail(409, row["state"])
        if state == "received":
            self.db.execute("UPDATE transfers SET state=?,signature=? WHERE id=?", (state, signature, row["id"]))
        else:
            self.finish(row["id"], state, signature)
        return self.status(self.transfer(request, "receiver"))

    async def inbox(self, request):
        receiver = self.receiver(request)
        self.cleanup()
        mode = request.query.get("mode", "all")
        permitted = {"all": ("auto", "websocket", "polling"), "websocket": ("auto", "websocket", ""),
                     "polling": ("auto", "polling", ""), "forced-polling": ("polling", "", "")}
        if mode not in permitted:
            fail(400, "invalid_mode")
        return web.json_response({"ids": [row["id"] for row in self.db.execute(
            """SELECT t.id FROM transfers t JOIN pairs p ON t.pair=p.id
                WHERE t.receiver=? AND t.state IN ('queued','received') AND p.mode IN (?,?,?)
                ORDER BY t.committed,t.id LIMIT 256""",
            (receiver["id"], *permitted[mode]))]})

    async def events(self, request):
        receiver_id = self.receiver(request)["id"]
        socket = web.WebSocketResponse(heartbeat=20, max_msg_size=1024)
        await socket.prepare(request)
        queue = asyncio.Queue(maxsize=1)
        clients = self.clients.setdefault(receiver_id, set())
        clients.add(queue)

        async def send():
            while True:
                await queue.get()
                await socket.send_json({"changed": True})

        task = asyncio.create_task(send())
        queue.put_nowait(None)
        try:
            async for _ in socket:
                await socket.close(code=1003, message=b"read-only events")
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            clients.discard(queue)
            if not clients:
                self.clients.pop(receiver_id, None)
        return socket

    def reserved(self):
        transfers = self.one("""SELECT COALESCE(SUM(bytes + ((bytes+?-1)/?)*16),0) AS n FROM transfers
            WHERE state IN ('uploading','queued','received')""", CHUNK, CHUNK)["n"]
        return transfers + self.one("SELECT COALESCE(SUM(length(ciphertext)),0) AS n FROM preferences")["n"]

    async def publish_preferences(self, request):
        receiver = self.receiver(request)
        pair = identifier(request.match_info["pair"])
        if not self.one("SELECT 1 FROM pairs WHERE id=? AND receiver=? AND active=1 AND revoked=0", pair, receiver["id"]):
            fail(404, "pair_missing")
        if request.path.endswith("/routines"):
            pair = "routines:" + pair
        if request.method == "DELETE":
            self.db.execute("DELETE FROM preferences WHERE pair=?", (pair,))
            return web.json_response({"ok": True})
        data = await body(request)
        if (set(data) != {"version", "id", "ciphertext", "expires_at"} or type(data["version"]) is not int
                or data["version"] != 1 or type(data["expires_at"]) is not int
                or not time.time() < data["expires_at"] <= time.time() + DAY
                or len(decode(data["ciphertext"], 65536)) < 17):
            fail(400, "invalid_envelope")
        self.cleanup()
        identity = identifier(data["id"])
        previous = self.one("SELECT * FROM preferences WHERE pair=?", pair)
        if previous and previous["id"] == identity and (
                previous["ciphertext"] != data["ciphertext"] or previous["expires"] != data["expires_at"]):
            fail(409, "immutable_envelope")
        size = len(data["ciphertext"]) - (len(previous["ciphertext"]) if previous else 0)
        if self.reserved() + size > self.quota:
            fail(507, "spool_full")
        self.db.execute("INSERT OR REPLACE INTO preferences VALUES (?,?,?,?)",
                        (pair, identity, data["ciphertext"], data["expires_at"]))
        return web.json_response({"id": identity})

    async def get_preferences(self, request):
        pair = self.pair(request)
        slot = ("routines:" if request.path.endswith("/routines") else "") + pair["id"]
        found = self.one("SELECT * FROM preferences WHERE pair=? AND expires>?", slot, int(time.time()))
        if not found:
            fail(404, "no_preferences")
        return web.json_response({"version": 1, "id": found["id"], "expires_at": found["expires"],
                                  "ciphertext": found["ciphertext"]})

    async def diagnostics(self, request):
        owner = self.receiver(request)["id"]
        self.cleanup()
        states = {row["state"]: row["n"] for row in self.db.execute(
            "SELECT state,count(*) AS n FROM transfers WHERE receiver=? GROUP BY state", (owner,))}
        return web.json_response({"version": VERSION, "quota_bytes": self.quota, "reserved_bytes": self.reserved(),
                                  "deliveries": states, "events_connected": bool(self.clients.get(owner))})

    async def health(self, _request):
        return web.json_response({"ok": True})

    def app(self):
        app = web.Application(client_max_size=CHUNK + 32, middlewares=[no_cache])
        app.add_routes([
            web.get("/healthz", self.health), web.get("/v1/diagnostics", self.diagnostics),
            web.delete("/v1/claim", self.disconnect),
            web.get("/v1/routines", self.get_preferences),
            web.put("/v1/pairs/{pair}/routines", self.publish_preferences),
            web.delete("/v1/pairs/{pair}/routines", self.publish_preferences),
            web.get("/v1/preferences", self.get_preferences),
            web.put("/v1/pairs/{pair}/preferences", self.publish_preferences),
            web.post("/v1/enroll", self.enroll), web.post("/v1/claim", self.claim),
            web.get("/v1/pairs", self.list_pairs), web.post("/v1/pairs", self.new_pair),
            web.delete("/v1/pairs/{pair}", self.revoke), web.post("/v1/presence", self.presence),
            web.get("/v1/capabilities", self.capabilities), web.post("/v1/delivery", self.delivery), web.post("/v1/transfers", self.create),
            web.get("/v1/transfers/{id}", self.get_status), web.delete("/v1/transfers/{id}", self.cancel),
            web.post("/v1/transfers/{id}/complete", self.complete), web.post("/v1/transfers/{id}/result", self.result),
            web.put("/v1/transfers/{id}/chunks/{index}", self.upload),
            web.get("/v1/transfers/{id}/chunks/{index}", self.download),
            web.get("/v1/inbox", self.inbox), web.get("/v1/events", self.events),
        ])

        async def reap():
            while True:
                self.cleanup()
                await asyncio.sleep(15)

        async def lifecycle(_app):
            task = asyncio.create_task(reap())
            try:
                yield
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                self.db.close()

        app.cleanup_ctx.append(lifecycle)
        return app


@web.middleware
async def no_cache(request, handler):
    try:
        response = await handler(request)
    except web.HTTPException as error:
        error.headers["Cache-Control"] = "no-store"
        error.headers["X-Content-Type-Options"] = "nosniff"
        raise
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("serve", "invite"))
    parser.add_argument("--data", type=Path, default=Path(os.getenv("REMOTE_SEND_DATA", "/data")))
    args = parser.parse_args()
    os.umask(0o077)
    relay = Relay(args.data, int(os.getenv("REMOTE_SEND_QUOTA", str(16 << 30))))
    if args.command == "invite":
        token = secrets.token_urlsafe(32)
        relay.db.execute("INSERT INTO invites VALUES(?,?)", (token_digest(token), int(time.time()) + 300))
        print(token)
        relay.db.close()
    else:
        web.run_app(relay.app(), host="0.0.0.0", port=8080, access_log=None)


if __name__ == "__main__":
    main()
