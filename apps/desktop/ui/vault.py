"""User-bound encrypted credentials. Keep storage identifiers compatible with the old CLI."""
from __future__ import annotations
import ctypes
import getpass
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def identifier(provider):
    if not re.fullmatch(r"(?:routines-publisher|openai|groq|assemblyai|deepgram|elevenlabs|together|baseten|cerebras|custom-[a-f0-9]{32}|device-[a-f0-9]{32}|relay-access-[a-f0-9]{32})", provider):
        raise ValueError("Unknown credential.")
    return f"luna-ocr-{provider}-api-key" if "-" not in provider else "mods-" + provider


def binding(kind, endpoint):
    return kind + "-" + hashlib.sha256(endpoint.encode()).hexdigest()[:32]


def location(provider):
    name = identifier(provider)
    if os.name == "nt":
        return Path(os.environ["LOCALAPPDATA"]) / "Desktop Mods/Credentials" / (name + ".dpapi")
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "credstore.encrypted" / name


def dpapi(data, decrypt=False):
    from ctypes import wintypes
    class Blob(ctypes.Structure):
        _fields_ = [("length", wintypes.DWORD), ("pointer", ctypes.c_void_p)]
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    function = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    buffer = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.addressof(buffer))
    target = Blob()
    try:
        if not function(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(target)):
            raise ValueError("Windows could not access the current user's credentials.")
        return ctypes.string_at(target.pointer, target.length)
    finally:
        ctypes.memset(buffer, 0, len(data))
        if target.pointer:
            ctypes.memset(target.pointer, 0, target.length)
            kernel.LocalFree(target.pointer)


def crypt(provider, data, decrypt=False):
    if os.name == "nt":
        return dpapi(data, decrypt)
    run = subprocess.run(["systemd-creds", "decrypt" if decrypt else "encrypt", "--user",
                          "--name=" + identifier(provider), "-", "-"], input=data, capture_output=True, timeout=10)
    if run.returncode:
        raise ValueError("The system credential store is unavailable. Check the login session.")
    return run.stdout


def store(provider, value):
    value = value.strip()
    if not value or len(value) > 8192 or "\n" in value or "\r" in value:
        raise ValueError("Invalid credential.")
    path = location(provider)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    data = crypt(provider, value.encode())
    if crypt(provider, data, decrypt=True) != value.encode():
        raise ValueError("The credential could not be verified.")
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    Path(f.name).replace(path)


def read(provider):
    path = location(provider)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
        raise ValueError("No matching credential was found.")
    return crypt(provider, path.read_bytes(), decrypt=True).decode().strip()


def main(operation, provider):
    if operation == "status":
        print("configured" if location(provider).is_file() else "missing")
    elif operation == "set":
        store(provider, getpass.getpass("Provider key • "))
    elif operation == "remove":
        location(provider).unlink(missing_ok=True)
    elif operation == "read" and not sys.stdout.isatty():
        sys.stdout.write(read(provider))
    else:
        return 2


if __name__ == "__main__":
    try:
        raise SystemExit(main(*sys.argv[1:]))
    except (ValueError, OSError, subprocess.SubprocessError):
        raise SystemExit("Credential operation unavailable.")
