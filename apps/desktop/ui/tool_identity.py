"""Find an independently installed client from the OS, never from its request.

This protects against accidental delegation and renamed/stale clients. It is
not an OS sandbox against someone already controlling the user's account.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import stat
import sys

APPS = {"kol": ("kol", "kol-desktop", "transcribe"), "imagegen": ("imagegen",)}
PROVIDERS = {"kol": {"openai", "groq", "assemblyai", "deepgram", "elevenlabs"}, "imagegen": {"openai"}}


def kol_installation(path, info):
    # Use the OS executable path, never a caller-supplied ID or PATH lookup.
    # A process still running from a replaced file must not inherit a grant.
    if not path.is_absolute() or not os.path.samestat(info, path.stat()):
        raise ValueError("Restart Kol after upgrading.")
    if sys.platform == "linux":
        import pwd

        local = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".local"
        link = local / "bin" / path.name
        # Local packages move between version directories. Only the current
        # launcher target in that package layout represents this installation.
        if (
            path.parent.parts[-2:] == ("usr", "bin")
            and path.parent.parent.parent.parent == local / "opt"
            and re.fullmatch(r"kol-v\d+\.\d+\.\d+", path.parents[2].name)
            and link.resolve() == path
        ):
            return str(link)
    return os.path.normcase(str(path))


def identity(path, file, *, include_build=False):
    name = path.name.lower().removesuffix(".exe") if os.name == "nt" else path.name
    app = next((key for key, names in APPS.items() if name in names), None)
    info = os.fstat(file.fileno())
    if (
        app is None
        or not stat.S_ISREG(info.st_mode)
        or not 0 < info.st_size < 512 * 1024 * 1024
        or (
            os.name != "nt"
            and (info.st_uid not in (0, os.getuid()) or info.st_mode & 0o022)
        )
    ):
        raise ValueError("Select the installed Kol or ImageGen executable.")
    magic = file.read(4)
    if (os.name == "nt" and not magic.startswith(b"MZ")) or (
        os.name != "nt" and magic != b"\x7fELF"
    ):
        raise ValueError("Only compiled applications can use provider access.")
    if app == "kol":
        installation = {"name": name, "installation": kol_installation(path, info)}
        if not include_build:
            return app, installation
    h = hashlib.sha256(magic)
    while chunk := file.read(256 * 1024):
        h.update(chunk)
    build = {"name": name, "sha256": h.hexdigest()}
    # Older approvals must remain bound to the approved executable bytes.
    # Only the OS-identified caller can present these alternatives.
    return app, (installation, build) if app == "kol" else build


def selected(path, *, include_build=False):
    path = Path(path).resolve(strict=True)
    with path.open("rb") as file:
        return identity(path, file, include_build=include_build)


def windows_process(pid):
    import ctypes
    from ctypes import wintypes as wt

    class Basic(ctypes.Structure):
        _fields_ = [
            (field, ctypes.c_void_p)
            for field in ("exit", "peb", "affinity", "priority", "process", "parent")
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
    kernel.OpenProcess.restype = wt.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [
        wt.HANDLE,
        wt.DWORD,
        wt.LPWSTR,
        ctypes.POINTER(wt.DWORD),
    ]
    kernel.CloseHandle.argtypes = [wt.HANDLE]
    query = ctypes.WinDLL("ntdll").NtQueryInformationProcess
    query.argtypes = [wt.HANDLE, wt.DWORD, ctypes.c_void_p, wt.DWORD, ctypes.c_void_p]
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        raise OSError("Unknown caller")
    try:
        size = wt.DWORD(32768)
        buffer = ctypes.create_unicode_buffer(size.value)
        info = Basic()
        if not kernel.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            raise OSError("Unknown executable")
        if (
            query(handle, 0, ctypes.byref(info), ctypes.sizeof(info), None)
            or info.process != pid
        ):
            raise OSError("Unknown parent")
        return Path(buffer.value).resolve(strict=True), info.parent
    finally:
        kernel.CloseHandle(handle)


def caller(*, include_build=False):
    pid = os.getppid()
    if sys.platform == "linux":
        # On Unix the launcher execs the isolated interpreter, preserving ppid.
        link = Path("/proc") / str(pid) / "exe"
        path = Path(os.readlink(link))
        if link.lstat().st_uid != os.getuid():
            raise ValueError("Unknown application.")
        with link.open("rb") as file:
            result = identity(path, file, include_build=include_build)
        if os.getppid() != pid:
            raise ValueError("Client disconnected.")
        return result
    if os.name == "nt":
        base = Path(__file__).resolve().parents[1]
        path, parent = windows_process(pid)
        if path != base / "mods.exe":
            raise ValueError("Unknown launcher.")
        path, parent = windows_process(parent)
        if path == base.parent / "commands" / "mods.exe":
            path, parent = windows_process(parent)
        return selected(path, include_build=include_build)
    raise ValueError("Unsupported client platform.")


def supports(app, provider):
    return provider in PROVIDERS.get(app, ()) or (
        app in APPS and bool(re.fullmatch(r"custom-[a-f0-9]{32}", provider))
    )


def admitted(state, app, provider, pin=None):
    if not supports(app, provider) or not state.enabled("ai-providers"):
        return False
    grants = state.get(f"grant.{app}.{provider}", [])
    if not isinstance(grants, list):
        return False
    if app == "kol" and isinstance(pin, tuple):
        return any(candidate in grants for candidate in pin)
    return bool(grants) if pin is None else pin in grants


def discover():
    """Snapshot installed builds in standard application locations, never the working directory."""
    roots = [Path.home() / ".local/bin", Path("/usr/local/bin"), Path("/usr/bin")]
    if os.name == "nt":
        roots = [
            Path(os.environ[name]) / folder
            for name in ("LOCALAPPDATA", "ProgramFiles")
            if name in os.environ
            for folder in (
                "Programs/Kol",
                "Programs/ImageGen",
                "Kol",
                "ImageGen",
                "Microsoft/WinGet/Links",
            )
        ]
    found = {app: [] for app in APPS}
    found["kol-builds"] = []
    for app, names in APPS.items():
        for name in names:
            for root in roots:
                path = root / (name + (".exe" if os.name == "nt" else ""))
                try:
                    if not path.is_file() or not os.access(path, os.X_OK):
                        continue
                    owner, pin = selected(path, include_build=True)
                    if owner == "kol":
                        pin, build = pin
                        if build not in found["kol-builds"]:
                            found["kol-builds"].append(build)
                    if owner == app and pin not in found[app]:
                        found[app].append(pin)
                    break
                except (OSError, ValueError):
                    continue
    return found
