import hashlib
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
import updater


def test_semantic_release_selection():
    versions = [{"tag_name": tag, "prerelease": pre, "draft": draft} for tag, pre, draft in [
        ("browser-v10.0.0", False, False), ("desktop-v0.2.0", False, False),
        ("desktop-v0.10.0", False, False), ("desktop-v1.0.0-rc.1", False, False),
        ("desktop-v2.0.0", True, False), ("desktop-v2.0.1", False, True)]]
    assert updater.stable(versions)[0] == (0, 10, 0)
    with pytest.raises(ValueError):
        updater.stable([])


def test_download_requires_both_checks(tmp_path, monkeypatch):
    archive = b"private test"
    files = {updater.PACKAGE: archive, updater.CHECKSUMS: (
        hashlib.sha256(archive).hexdigest() + "  " + updater.PACKAGE + "\n").encode()}
    assets = {name: dict(id=index, state="uploaded", digest="sha256:" + hashlib.sha256(data).hexdigest())
              for index, (name, data) in enumerate(files.items())}
    def fake(path, target):
        target.write(files[target.name.split("/")[-1]] if sys.platform != "win32" else files[Path(target.name).name])
    monkeypatch.setattr(updater, "github", fake)
    assert updater.download(tmp_path, assets).read_bytes() == archive
    other = tmp_path / "tampered"
    other.mkdir()
    files[updater.PACKAGE] = b"tampered"
    with pytest.raises(ValueError, match="digest"):
        updater.download(other, assets)
    other = tmp_path / "unexpected"
    other.mkdir()
    assets[updater.PACKAGE]["digest"] = "sha256:" + hashlib.sha256(files[updater.PACKAGE]).hexdigest()
    with pytest.raises(ValueError, match="checksum"):
        updater.download(other, assets)


def test_check_does_not_install(monkeypatch):
    monkeypatch.setattr(updater, "latest", lambda: ((0, 9, 1), "a" * 40, {}))
    monkeypatch.setattr(updater, "download", lambda *a: pytest.fail("unexpected download"))
    monkeypatch.setattr(updater, "install", lambda *a: pytest.fail("unexpected installation"))
    if updater.WINDOWS or not updater.RELEASE_ID:
        assert updater.update(True)["method"] == "offline"
    else:
        assert updater.update(True)["stable"] == "0.9.1"


def test_windows_offline_archive_no_private_access(tmp_path, monkeypatch):
    import json
    import zipfile
    monkeypatch.setattr(updater, "WINDOWS", True)
    monkeypatch.setattr(updater, "FLAVOR", "windows-x64")
    monkeypatch.setattr(updater, "ROOT", tmp_path)
    monkeypatch.setattr(updater, "github", lambda *args: pytest.fail("unexpected GitHub request"))
    monkeypatch.setattr(updater, "install", lambda *args: pytest.fail("unexpected activation"))
    archive = tmp_path / "Desktop Mods.zip"
    (tmp_path / "release.json").write_text(json.dumps({"version": "0.1.0", "revision": "b"*40}))
    info = {"version":"0.2.0", "revision":"a"*40, "platform":"windows-x64"}
    with zipfile.ZipFile(archive, "w") as package:
        package.writestr("release.json", json.dumps(info))

    def args(revision="a"*40, version="0.2.0"):
        return ["--archive", str(archive), "--version", version, "--revision", revision,
                "--sha256", updater.digest(archive), "--check"]

    assert updater.command(args())["archive_verified"]
    with pytest.raises(ValueError, match="digest"):
        updater.command(args()[:-2]+["c"*64])
    with pytest.raises(ValueError, match="commit"):
        updater.command(args(revision="e"*40))
    with pytest.raises(ValueError, match="rollback"):
        updater.command(args(version="0.0.9"))
    with zipfile.ZipFile(archive, "a") as package:
        package.writestr("../escape.txt", "test")
    with pytest.raises(ValueError, match="unsafe"):
        updater.command(args())
    assert not (tmp_path / "escape.txt").exists()


def test_kde_launcher_icon_uses_indexed_hicolor_size():
    import runpy

    package = Path(__file__).resolve().parents[1] / "packaging"
    installer = runpy.run_path(str(package / "activate.py"))
    paths = installer["change_paths"]()
    for launcher in package.glob("*.desktop"):
        name = next(line[5:] for line in launcher.read_text().splitlines() if line.startswith("Icon="))
        icon = installer["SHARE"] / "icons/hicolor/512x512/apps" / (name + ".png")
        assert paths[icon] == installer["BASE"] / "current/shared/design/brand/lifeops-soft-compass.png"


@pytest.mark.parametrize("name", ["mods", "mods-private"])
def test_release_source_survives_rename(monkeypatch, name):
    def github(path):
        if not path:
            return dict(id=0, name=name, visibility="private", owner=dict(login="DovieW"))
        if path.startswith("/releases?"):
            return [dict(tag_name="desktop-v1.2.3", draft=False, prerelease=False, assets=[])]
        assert path == "/commits/desktop-v1.2.3"
        return {"sha": "f" * 40}
    assert updater.REMOTE == "repositories/0"
    monkeypatch.setattr(updater, "github", github)
    assert updater.latest()[:2] == ((1, 2, 3), "f" * 40)


@pytest.mark.parametrize("change", [dict(id=1), dict(owner=dict(login="other")), dict(visibility="public")])
def test_reject_wrong_repository_before_release_lookup(monkeypatch, change):
    def github(path):
        assert path == ""
        return dict(id=0, visibility="private", owner=dict(login="DovieW")) | change
    monkeypatch.setattr(updater, "github", github)
    with pytest.raises(ValueError, match="repository"):
        updater.latest()
