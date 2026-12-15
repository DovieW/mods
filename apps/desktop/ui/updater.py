"""Stable Desktop Mods packages from the private upstream, or a verified offline archive."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import zipfile

RELEASE_ID = 0  # Source builds use offline packages.
REMOTE = f"repositories/{RELEASE_ID}"
WINDOWS = os.name == "nt"
FLAVOR = "windows-x64" if WINDOWS else "kde-linux-x64"
PACKAGE = f"desktop-mods-{FLAVOR}" + (".zip" if WINDOWS else ".tar.gz")
CHECKSUMS = "SHA256SUMS.txt"
TAG = re.compile(r"desktop-v(\d+)\.(\d+)\.(\d+)")
ROOT = Path(__file__).resolve().parents[1]


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def github(path, target=None):
    args = ["gh", "api", "--hostname", "github.com", REMOTE + path]
    if target:
        args.extend(["-H", "Accept: application/octet-stream"])
    try:
        result = subprocess.run(args, timeout=600 if target else 30, stdout=target or subprocess.PIPE,
                                stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, check=True,
                                env=dict(os.environ, GH_PROMPT_DISABLED="1"))
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError("Private updates unavailable. Use a verified offline package on a work device.") from error
    if not target:
        return json.loads(result.stdout)


def stable(releases):
    candidates = []
    for release in releases:
        tag = TAG.fullmatch(release["tag_name"])
        if tag and not release["prerelease"] and not release["draft"]:
            candidates.append((tuple(map(int, tag.groups())), release))
    require(candidates, "No stable Desktop Mods release is available.")
    return max(candidates, key=lambda item: item[0])


def latest():
    # A public source repository can take over the former release repository name.
    repo = github("")
    require(repo.get("id") == RELEASE_ID and repo.get("owner", {}).get("login") == "DovieW"
            and repo.get("visibility") == "private", "Unexpected release repository.")
    releases = []
    for page in range(1, 101):
        more = github(f"/releases?per_page=100&page={page}")
        releases.extend(more)
        if len(more) < 100:
            break
    version, release = stable(releases)
    revision = github("/commits/" + release["tag_name"])["sha"]
    require(re.fullmatch("[a-f0-9]{40}", revision), "Invalid release revision.")
    return version, revision, {a["name"]: a for a in release["assets"]}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(folder, assets):
    for name in (CHECKSUMS, PACKAGE):
        asset = assets.get(name)
        require(asset and asset["state"] == "uploaded" and isinstance(asset["id"], int), "Missing release asset.")
        with (folder / name).open("xb") as stream:
            github("/releases/assets/" + str(asset["id"]), stream)
        require(asset.get("digest") == "sha256:" + digest(folder / name), "Release asset digest mismatch.")
    items = (folder / CHECKSUMS).read_text(encoding="ascii").splitlines()
    require(items.count(digest(folder / PACKAGE) + "  " + PACKAGE) == 1, "No matching release checksum.")
    return folder / PACKAGE


def unpack(package, folder, version, revision):
    if WINDOWS:
        with zipfile.ZipFile(package) as archive:
            seen = set()
            for entry in archive.infolist():
                member = entry.filename.removesuffix("/")
                require(member.casefold() not in seen and (entry.external_attr >> 16) & 0o170000 != 0o120000
                        and all(part not in ("", ".", "..") and not part.endswith((" ", "."))
                                for part in member.split("/")), "Duplicate or unsafe member.")
                seen.add(member.casefold())
                require("\\" not in entry.filename and ":" not in entry.filename and
                        (folder / entry.filename).resolve().is_relative_to(folder.resolve()), "Invalid archive path.")
            archive.extractall(folder)
    else:
        with tarfile.open(package, "r:gz") as archive:
            archive.extractall(folder, filter="data")
    info = json.loads((folder / "release.json").read_text(encoding="utf8"))
    require(info["version"] == version and info["revision"] == revision and info["platform"] == FLAVOR,
            "Release does not match the requested platform, version and commit.")


def install(folder, migrate=False):
    args = (["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
             str(folder / "install.ps1")] if WINDOWS else [str(folder / "install.sh")])
    if migrate:
        args.append("-MigrateBrowser" if WINDOWS else "--migrate-browser")
    result = subprocess.run(args, capture_output=True, timeout=240)
    require(not result.returncode, "Installation did not complete. Inspect the selected package and running services.")
    return json.loads(result.stdout)


def update(check=False):
    from main import browser_status
    current = ROOT / "release.json"
    info = json.loads(current.read_text()) if current.is_file() else {}
    require(not WINDOWS or check, "Use the verified offline archive and install.ps1 to update a work PC.")
    if WINDOWS or not RELEASE_ID:
        return {"installed": info.get("version"), "method": "offline", "network_checked": False}
    version, revision, assets = latest()
    name = ".".join(map(str, version))
    old = info.get("version")
    new = not old or version > tuple(map(int, old.split("-")[0].split("."))) or (
        "-rc." in old and name == old.split("-")[0])
    if old == name:
        require(info["revision"] == revision, "Selected revision differs from the stable tag.")
    result = {"installed": old, "stable": name, "revision": revision, "update_available": new}
    if check or not new:
        return result
    require(old, "Install the initial package using dotfiles mods install.")
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "package"
        unpack(download(Path(tmp), assets), folder, name, revision)
        return {**result, "activation": install(folder, browser_status().get("current", False))}


def command(arguments):
    """Use the same manifest and activation checks for a package carried to a work PC."""
    args = list(arguments)
    check = "--check" in args
    if check:
        args.remove("--check")
    if not args:
        return update(check)
    options = dict(zip(args[::2], args[1::2]))
    require(len(args) == 8 and set(options) == {"--archive", "--version", "--revision", "--sha256"},
            "Use mods update [--check] [--archive FILE --version X.Y.Z --revision COMMIT --sha256 DIGEST].")
    archive = Path(options["--archive"])
    revision, name, expected = options["--revision"], options["--version"], options["--sha256"].lower()
    require(TAG.fullmatch("desktop-v" + name) and re.fullmatch("[a-f0-9]{40}", revision)
            and re.fullmatch("[a-f0-9]{64}", expected), "Supply the stable release's exact version, commit and digest.")
    require(archive.is_file() and not archive.is_symlink(), "Select a regular release archive.")
    current = ROOT / "release.json"
    require(current.is_file(), "Install the initial Desktop Mods package first.")
    info = json.loads(current.read_text(encoding="utf8"))
    old = info["version"]
    version = tuple(map(int, name.split(".")))
    require(version >= tuple(map(int, old.split("-")[0].split("."))), "Use the release rollback command for a downgrade.")
    require(name != old or revision == info["revision"], "Installed version has a different source revision.")
    with tempfile.TemporaryDirectory() as tmp:
        import shutil
        # Hash a private copy. A removable drive may change while a package is being checked.
        source, folder = Path(tmp) / PACKAGE, Path(tmp) / "package"
        shutil.copyfile(archive, source)
        require(digest(source) == expected, "Offline release digest mismatch.")
        try:
            unpack(source, folder, name, revision)
        except (tarfile.TarError, zipfile.BadZipFile, KeyError) as exc:
            raise ValueError("Invalid release archive.") from exc
        result = {"method": "offline", "installed": old, "stable": name, "revision": revision,
                  "network_checked": False, "update_available": name != old, "archive_verified": True}
        if check or old == name:
            return result
        from main import browser_status
        return {**result, "activation": install(folder, browser_status().get("current", False))}
