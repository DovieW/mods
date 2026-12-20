import os
import base64
import secrets
import tempfile
import time
import unittest
import uuid
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer

from relay import Relay, token_digest


class MailboxTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.relay = Relay(Path(self.directory.name), 16 << 30)
        self.client = TestClient(TestServer(self.relay.app()))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        invite = secrets.token_urlsafe(32)
        self.relay.db.execute("INSERT INTO invites VALUES (?,?)", (token_digest(invite), int(time.time()) + 60))
        self.receiver = (await self.call("POST", "/v1/enroll", invite, {"name": "Fixture"}))["token"]
        info = await self.call("POST", "/v1/pairs", self.receiver)
        self.pair = info["pair_id"]
        self.sender = info["token"]
        await self.call("POST", "/v1/claim", self.sender)

    async def call(self, method, path, token, data=None, status=200, raw=None):
        kwargs = {"data": raw} if raw is not None else {"json": data or {}} if method in ("POST", "PUT") else {}
        async with self.client.request(method, path, headers={"Authorization": "Bearer " + token}, **kwargs) as response:
            self.assertEqual(response.headers.get("Cache-Control"), "no-store")
            self.assertEqual(response.status, status, await response.text())
            return await response.json()

    async def send(self, action, session=None):
        transfer = str(uuid.uuid4())
        path = "/v1/transfers/" + transfer
        manifest = base64.urlsafe_b64encode(b"encrypted  fixture").decode().rstrip("=")
        await self.call("POST", "/v1/transfers", self.sender,
                        {"id": transfer, "action": action, "bytes": 3, "manifest": manifest, "paste_session": session})
        await self.call("POST", path + "/complete", self.sender, status=409)
        await self.call("PUT", path + "/chunks/1", self.sender, raw=b"x" * 19)
        await self.call("PUT", path + "/chunks/1", self.sender, raw=b"x" * 19)
        await self.call("PUT", path + "/chunks/1", self.sender, raw=b"y" * 19, status=409)
        self.assertEqual((await self.call("GET", path, self.sender))["parts"], [1])
        await self.call("POST", path + "/complete", self.sender)
        return transfer, path

    async def test_zero_byte_focus_request_is_opaque_and_requires_no_chunks(self):
        identity = str(uuid.uuid4())
        path = "/v1/transfers/" + identity
        manifest = base64.urlsafe_b64encode(b"x" * 72).decode().rstrip("=")
        await self.call("POST", "/v1/transfers", self.sender,
                        {"id": identity, "action": "copy", "bytes": 0, "manifest": manifest, "paste_session": None})
        await self.call("POST", path + "/complete", self.sender)
        self.assertEqual((await self.call("GET", path, self.receiver))["parts"], [])
        for state in ("received", "copied"):
            signature = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
            await self.call("POST", path + "/result", self.receiver, {"state": state, "signature": signature})
        self.assertEqual((await self.call("GET", path, self.sender))["signature"], signature)

    async def test_queued_copy_survives_reconnect_and_uses_forced_polling(self):
        await self.call("POST", "/v1/delivery", self.sender, {"mode": "polling"})
        async with self.client.ws_connect("/v1/events", headers={"Authorization": "Bearer " + self.receiver}) as ws:
            self.assertEqual(await ws.receive_json(timeout=3), {"changed": True})
            transfer, path = await self.send("copy")
            self.assertEqual(await ws.receive_json(timeout=3), {"changed": True})
        self.assertEqual((await self.call("GET", "/v1/inbox?mode=websocket", self.receiver))["ids"], [])
        self.assertEqual((await self.call("GET", "/v1/inbox?mode=polling", self.receiver))["ids"], [transfer])
        signature = base64.urlsafe_b64encode(b"r" * 32).decode().rstrip("=")
        await self.call("POST", path + "/result", self.receiver, {"state": "received", "signature": signature})
        for _ in range(2):
            await self.call("POST", path + "/result", self.receiver, {"state": "copied", "signature": signature})
        self.assertEqual((await self.call("GET", path, self.sender))["state"], "copied")
        self.assertFalse((self.relay.payloads / transfer).exists())

    async def test_paste_expires_on_session_loss_and_cannot_be_replayed(self):
        session = str(uuid.uuid4())
        await self.call("POST", "/v1/presence", self.receiver, {"session": session, "folders": []})
        _, path = await self.send("paste", session)
        await self.call("POST", "/v1/presence", self.receiver, {"session": None, "folders": []})
        self.assertEqual((await self.call("GET", path, self.sender))["state"], "expired")
        await self.call("POST", "/v1/presence", self.receiver, {"session": str(uuid.uuid4()), "folders": []})
        self.assertEqual((await self.call("GET", "/v1/inbox", self.receiver))["ids"], [])

    async def test_revocation_drops_queued_items_and_access(self):
        transfer, path = await self.send("save")
        await self.call("GET", path + "/chunks/1", self.sender, status=404)
        await self.call("DELETE", "/v1/pairs/" + self.pair, self.receiver)
        await self.call("GET", "/v1/capabilities", self.sender, status=401)
        self.assertFalse((self.relay.payloads / transfer).exists())

    async def test_signed_routine_slot_is_separate_and_revocable(self):
        blob = {"version": 1, "id": str(uuid.uuid4()), "ciphertext": secrets.token_urlsafe(32),
                "expires_at": int(time.time()) + 600}
        path = "/v1/pairs/" + self.pair
        await self.call("PUT", path + "/preferences", self.receiver, blob)
        await self.call("GET", "/v1/routines", self.sender, status=404)
        second = dict(blob, id=str(uuid.uuid4()))
        await self.call("PUT", path + "/routines", self.sender, second, 401)
        await self.call("PUT", path + "/routines", self.receiver, second)
        self.assertEqual(await self.call("GET", "/v1/routines", self.sender), second)
        self.assertEqual(await self.call("GET", "/v1/preferences", self.sender), blob)
        await self.call("DELETE", path + "/routines", self.receiver)
        await self.call("GET", "/v1/routines", self.sender, status=404)
        self.assertEqual(await self.call("GET", "/v1/preferences", self.sender), blob)
        await self.call("PUT", path + "/routines", self.receiver, second)
        await self.call("DELETE", path, self.receiver)
        self.assertEqual(self.relay.reserved(), 0)

    async def test_configuration_envelope_is_private_immutable_and_expires(self):
        blob = {"version": 1, "id": str(uuid.uuid4()), "ciphertext": secrets.token_urlsafe(32),
                "expires_at": int(time.time()) + 600}
        dest = "/v1/pairs/" + self.pair + "/preferences"
        await self.call("PUT", dest, self.sender, blob, 401)
        await self.call("PUT", dest, self.receiver, dict(blob, token="invalid"), 400)
        await self.call("PUT", dest, self.receiver, dict(blob, expires_at=0), 400)
        for _ in range(2):
            await self.call("PUT", dest, self.receiver, blob)
        await self.call("PUT", dest, self.receiver, dict(blob, ciphertext=secrets.token_urlsafe(32)), 409)
        await self.call("GET", "/v1/preferences", self.receiver, status=401)
        other = (await self.call("POST", "/v1/pairs", self.receiver))["token"]
        await self.call("POST", "/v1/claim", other)
        await self.call("GET", "/v1/preferences", other, status=404)
        self.assertEqual(await self.call("GET", "/v1/preferences", self.sender), blob)
        self.relay.db.execute("UPDATE preferences SET expires=0")
        await self.call("GET", "/v1/preferences", self.sender, status=404)
        self.relay.cleanup()
        self.assertEqual(self.relay.reserved(), 0)

    async def test_sender_revocation_and_receiver_diagnostics(self):
        dest = "/v1/pairs/" + self.pair + "/preferences"
        blob = {"version": 1, "id": str(uuid.uuid4()), "ciphertext": secrets.token_urlsafe(32),
                "expires_at": int(time.time()) + 600}
        self.relay.quota = 10
        await self.call("PUT", dest, self.receiver, blob, 507)
        self.relay.quota = 4096
        await self.call("PUT", dest, self.receiver, blob)
        await self.send("save")
        await self.call("GET", "/v1/diagnostics", self.sender, status=401)
        report = await self.call("GET", "/v1/diagnostics", self.receiver)
        self.assertEqual(report["reserved_bytes"], 19 + len(blob["ciphertext"]))
        self.assertEqual(report["deliveries"], {"queued": 1})
        self.assertNotIn(self.pair, str(report))
        await self.call("DELETE", "/v1/claim", self.sender)
        await self.call("GET", "/v1/preferences", self.sender, status=401)
        self.assertEqual(self.relay.reserved(), 0)
        self.assertFalse((await self.call("GET", "/v1/inbox", self.receiver))["ids"])

    async def test_outage_polling_and_websocket_reconnection(self):
        identity, _ = await self.send("copy")
        async with self.client.ws_connect("/v1/events", headers={"Authorization": "Bearer " + self.receiver}) as ws:
            self.assertEqual(await ws.receive_json(timeout=2), {"changed": True})
            self.assertEqual((await self.call("GET", "/v1/inbox?mode=websocket", self.receiver))["ids"], [identity])
        self.assertEqual((await self.call("GET", "/v1/inbox?mode=polling", self.receiver))["ids"], [identity])
        await self.call("POST", "/v1/delivery", self.sender, {"mode": "websocket"})
        self.assertEqual((await self.call("GET", "/v1/inbox?mode=polling", self.receiver))["ids"], [])
        async with self.client.ws_connect("/v1/events", headers={"Authorization": "Bearer " + self.receiver}) as ws:
            self.assertEqual(await ws.receive_json(timeout=2), {"changed": True})
            self.assertEqual((await self.call("GET", "/v1/inbox?mode=websocket", self.receiver))["ids"], [identity])
