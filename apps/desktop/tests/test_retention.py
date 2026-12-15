"""Exercise the real manifest checks with small, disposable installations."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("installer", Path(__file__).parents[1] / "packaging/activate.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


def install(base, version):
    folder = base / version
    (folder / "ui").mkdir(parents=True)
    (folder / "release.json").write_text(json.dumps({
        "version": version, "revision": "0" * 40,
        "platform": "windows-x64" if os.name == "nt" else "kde-linux-x64",
    }))
    suffix = ".exe" if os.name == "nt" else ""
    for name in ["activate.py", "ui/main.py", *[n + suffix for n in
                                               ("mods", "desktop-mods", "browser-mods-ai", "screenshot-tools")]]:
        (folder / name).touch()
    manifest = {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                for p in folder.rglob("*") if p.is_file()}
    (folder / "manifest.json").write_text(json.dumps(manifest))
    return folder


def test_prune_only_unused_intact_releases(tmp_path):
    base = tmp_path.resolve()
    current, previous, old, active, host, edited, extra = [install(base, f"1.0.{i}") for i in range(7)]
    native = base / "host.json"
    native.write_text(json.dumps({"path": str(host / "desktop-mods")}))
    (edited / "activate.py").write_text("edited")
    (extra / "notes").write_text("user data")
    unknown = base / "1.0.7"
    unknown.mkdir()
    if os.name != "nt":
        (base / "1.0.8").symlink_to(current)
    args = (base, current, previous, native, [active / "runtime/python"])
    assert installer.prune(*args, dry_run=True) == [old.name]
    assert old.exists()
    assert installer.prune(*args) == [old.name]
    assert not old.exists()
    assert installer.prune(*args) == []
    assert all(p.exists() for p in (current, previous, active, host, edited, extra, unknown))


def test_invalid_fallback_aborts_cleanup(tmp_path):
    base = tmp_path.resolve()
    current, previous, old = [install(base, f"2.0.{i}") for i in range(3)]
    (previous / "ui/main.py").unlink()
    with pytest.raises(OSError):
        installer.prune(base, current, previous, base / "host", [])
    assert old.is_dir()


@pytest.mark.skipif(os.name == "nt", reason="Linux release selection and rollback links")
def test_upgrade_then_rollback(tmp_path, monkeypatch):
    from types import SimpleNamespace
    base = tmp_path.resolve() / "installs"
    for key, path in {
        "BASE": base, "BIN": tmp_path / "bin", "SHARE": tmp_path / "share",
        "UNITS": tmp_path / "units", "NATIVE": tmp_path / "native.json",
        "LOCAL": tmp_path, "HOME": tmp_path,
    }.items():
        monkeypatch.setattr(installer, key, path)
    monkeypatch.setattr(installer, "property_of", lambda *_: "")
    args = SimpleNamespace(repair=False, offline=True, start=False, enable_palette=False,
                           wsl_companion=False, migrate_browser=False)

    def upgrade(version):
        root = install(tmp_path / "packages", version)
        monkeypatch.setattr(installer, "ROOT", root)
        return installer.linux_install(args, installer.verify(root))

    assert upgrade("1.0.0")["pruned"] == []
    assert upgrade("1.1.0")["pruned"] == []
    assert upgrade("1.2.0")["pruned"] == ["1.0.0"]
    assert installer.route() == base / "1.2.0"
    assert installer.rollback()["restored"] == "1.1.0"
    assert installer.route() == base / "1.1.0"
