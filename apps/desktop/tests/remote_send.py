"""Independent AES-GCM/HKDF wire test. Uses only disposable stores."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

exe = str(Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as directory:
    sandbox = Path(directory)
    env = {**os.environ, "HOME": directory, "XDG_DATA_HOME": directory,
           "XDG_CONFIG_HOME": directory, "LOCALAPPDATA": directory, "USERPROFILE": directory}
    saved = sandbox / "saved"
    saved.mkdir()
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    def run(*args):
        return subprocess.check_output([exe, "remote", *args], env=env)
    run("init-direct", "https://fixture.invalid", "--listen", f"127.0.0.1:{port}")
    run("folder", "Downloads", str(saved))
    worker = subprocess.Popen([exe, "remote", "run"], env=env)
    def retry(test):
        for _ in range(100):
            try:
                value = test()
                if value:
                    return value
            except (urllib.error.URLError, subprocess.CalledProcessError):
                pass
            time.sleep(0.1)
        raise AssertionError("fixture did not become ready")
    try:
        def decode(value):
            return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        def encode(value):
            return base64.urlsafe_b64encode(value).decode().rstrip("=")
        invite = json.loads(decode(retry(lambda: run("invite").decode().strip())))
        key = decode(invite["key"])
        token = invite["token"]
        def request(method, path, data=None, credential=token, expected=200):
            headers = {"Authorization": "Bearer " + credential}
            if isinstance(data, dict):
                data = json.dumps(data).encode()
                headers["Content-Type"] = "application/json"
            req = urllib.request.Request(base + "/v1" + path, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=3) as response:
                    assert response.status == expected
                    return json.load(response)
            except urllib.error.HTTPError as exc:
                assert exc.code == expected, (exc.code, expected, path)
                return json.load(exc)
        request("POST", "/claim", {})
        request("POST", "/claim", {})
        retry(lambda: request("GET", "/capabilities")["online"])
        request("GET", "/inbox", expected=404)
        request("GET", "/capabilities", credential="wrong", expected=401)
        # Even a valid pair with paste rights needs a separate Home approval.
        probe = uuid.uuid4()
        material = HKDF(algorithm=hashes.SHA256(), length=32, salt=probe.bytes,
                        info=b"remote-send/v1/payload").derive(key)
        body = json.dumps({"id": str(probe), "action": "focus"}).encode()
        request("POST", "/transfers", {"id": str(probe), "action": "copy", "bytes": 0,
                "manifest": encode(AESGCM(material).encrypt(bytes(12), body, None)), "paste_session": None})
        query = f"/transfers/{probe}"
        request("POST", query + "/complete", {})
        retry(lambda: request("GET", query)["state"] == "failed")
        assert request("POST", query + "/complete", {})["state"] == "failed"

        def transfer(name, payload):
            identity = uuid.uuid4()
            def derive(label):
                return HKDF(algorithm=hashes.SHA256(), length=32, salt=identity.bytes,
                            info=b"remote-send/v1/" + label).derive(key)
            aes = AESGCM(derive(b"payload"))
            def encrypt(index, data):
                return aes.encrypt(index.to_bytes(12, "big"), data, None)
            manifest = {"id": str(identity), "action": "save", "folder": "Downloads", "items": [
                {"kind": "file", "name": name, "mime": "application/octet-stream",
                 "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}]}
            create = {"id": str(identity), "action": "save", "bytes": len(payload),
                      "manifest": encode(encrypt(0, json.dumps(manifest).encode())), "paste_session": None}
            path = f"/transfers/{identity}"
            request("POST", "/transfers", create)
            request("POST", "/transfers", create)
            chunk_size = 4 << 20
            for index, offset in enumerate(range(0, len(payload), chunk_size), start=1):
                chunk = encrypt(index, payload[offset:offset + chunk_size])
                chunk_path = f"{path}/chunks/{index}"
                request("PUT", chunk_path, chunk)
                request("PUT", chunk_path, chunk)
                request("PUT", chunk_path, bytes([chunk[0] ^ 1]) + chunk[1:], expected=409)
                request("GET", chunk_path, expected=401)
            request("POST", path + "/complete", {})
            result = retry(lambda: (
                outcome if (outcome := request("GET", path))["state"] in {"saved", "failed"} else None))
            expected = hmac.new(derive(b"result"), f"{identity}\n{result['state']}".encode(), "sha256").digest()
            assert hmac.compare_digest(decode(result["signature"]), expected)
            return result["state"]
        payload = b"remote send" * 500000
        assert transfer("example.bin", payload) == "saved"
        assert (saved / "example.bin").read_bytes() == payload
        assert transfer("example.bin", b"overwrite") == "failed"
        assert (saved / "example.bin").read_bytes() == payload
        assert transfer("../escape", b"traversal") == "failed"
        assert not (sandbox / "escape").exists()
        scoped = json.loads(decode(run("invite-scoped", "--name", "Synthetic", "--allow", "preferences,clipboard").decode().strip()))
        assert scoped["version"] == 2
        item = scoped["routes"][0]
        assert item["kind"] == "direct" and "key" not in item
        proof = HKDF(algorithm=hashes.SHA256(), length=32, salt=uuid.UUID(scoped["device_id"]).bytes,
                     info=b"mods/routes/v1").derive(decode(scoped["key"]))
        data = "\n".join([scoped["device_id"], ",".join(scoped["allow"]), item["kind"], item["url"],
                            item["pair_id"], item["token"], str(item["expires_at"])]).encode()
        assert hmac.compare_digest(hmac.digest(proof, data, "sha256"), decode(item["proof"]))
        request("POST", "/claim", {}, credential=item["token"])
        owner = json.loads((sandbox / "desktop-mods/remote.json").read_bytes())["receiver"]["token"]
        dest = "/pairs/" + item["pair_id"] + "/preferences"
        blob = {"id": str(uuid.uuid4()), "version": 1, "ciphertext": encode(b"e"*32), "expires_at": int(time.time())+300}
        request("PUT", dest, blob, credential=owner)
        assert request("GET", "/preferences", credential=item["token"]) == blob
        request("GET", "/preferences", expected=404)
        request("PUT", dest, dict(blob, ciphertext=encode(b"a"*32)), credential=owner, expected=409)
        request("DELETE", "/claim", credential=item["token"])
        request("GET", "/preferences", credential=item["token"], expected=401)
        run("revoke", invite["pair_id"])
        request("GET", "/capabilities", expected=401)
        print("Remote Send v1 passed enrollment, two-chunk independent encryption, immutable retries, authorization, no-overwrite, traversal rejection, signed results and revocation.")
    finally:
        worker.terminate()
        worker.wait(timeout=10)
