"""An app-scoped, data-only routine publication. Keep signing authority on the publisher."""
import base64
import hashlib
import json

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from mods_actions import fields, number, validate, require, Invalid

MAX_FILE = 384 * 1024
MAX_PAYLOAD = 256 * 1024
MAX_REVISION = (1 << 53) - 1


def encode(raw):
    return base64.b64encode(raw).decode("ascii")


def decode(value):
    require(type(value) is str, "Expected base64")
    raw = base64.b64decode(value, validate=True)
    require(encode(raw) == value, "Noncanonical base64")
    return raw


def unique_fields(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "Duplicate JSON field")
    return data


def load(raw):
    require(len(raw) <= MAX_FILE, "Bundle is too large")
    try:
        return json.loads(raw.decode("utf8") if isinstance(raw, bytes) else raw, object_pairs_hook=unique_fields)
    except (RecursionError, UnicodeError, json.JSONDecodeError) as error:
        raise Invalid("Expected UTF-8 JSON") from error


def serialize(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def key_id(public):
    return hashlib.sha256(public).hexdigest()


def public_bytes(private_key):
    return private_key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)


def sign(private_key, platform, revision, routines):
    require(isinstance(private_key, rsa.RSAPrivateKey) and 2048 <= private_key.key_size <= 4096, "Invalid key")
    require(number(revision, 1, MAX_REVISION), "Invalid revision")
    validate(routines, platform)
    data = serialize(dict(version=1, platform=platform, revision=revision, routines=routines))
    require(len(data) <= MAX_PAYLOAD, "Split this routine bundle")
    signature = private_key.sign(data, padding.PKCS1v15(), hashes.SHA256())
    return serialize(dict(publicKey=encode(public_bytes(private_key)), signature=encode(signature), payload=encode(data)))


def verify(raw, platform, pin=None, after=0):
    envelope = load(raw)
    fields(envelope, ("publicKey", "payload", "signature"))
    key = decode(envelope["publicKey"])
    publisher = key_id(key)
    require(pin is None or publisher == pin, "Unrecognized publisher")
    require(256 <= len(key) <= 1024, "Invalid key")
    payload = decode(envelope["payload"])
    require(len(payload) <= MAX_PAYLOAD, "Oversize payload")
    public = serialization.load_der_public_key(key)
    require(isinstance(public, rsa.RSAPublicKey) and 2048 <= public.key_size <= 4096, "Invalid key")
    try:
        public.verify(decode(envelope["signature"]), payload, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature as error:
        raise Invalid("Signature check failed") from error
    data = load(payload)
    fields(data, ("version", "platform", "revision", "routines"))
    require(number(data["version"], 1, 1) and data["platform"] == platform, "Incompatible bundle")
    require(number(data["revision"], after + 1, MAX_REVISION), "Stale revision")
    validate(data["routines"], platform)
    return {**data, "publisher": publisher}
