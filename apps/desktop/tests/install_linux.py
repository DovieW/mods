import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

p = pathlib.Path
source = p(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as d:
    home = p(d)
    bin = home / ".local/bin"
    prev = home / ".local/lib/desktop-mods/0.0.99"
    prev.mkdir(parents=True)
    (prev / "desktop-mods").write_text("previous")
    (prev.parent / "current").symlink_to(prev.name)
    bin.mkdir(parents=True)
    (bin / "desktop-mods").symlink_to(prev.parent / "current/desktop-mods")
    env = dict(
        os.environ,
        HOME=d,
        XDG_CONFIG_HOME=str(home / ".config"),
        XDG_STATE_HOME=str(home / ".local/state"),
        XDG_DATA_HOME=str(home / ".local/share"),
        XDG_CACHE_HOME=str(home / ".cache"),
        XDG_RUNTIME_DIR=d,
        QT_QPA_PLATFORM="offscreen",
        DBUS_SESSION_BUS_ADDRESS="unix:path=" + d + "/fakebus",
        CODEX_HOME=str(home / ".codex"),
    )
    for k in [
        "WAYLAND_DISPLAY",
        "DISPLAY",
        "SSH_AUTH_SOCK",
        "MODS_CONFIG_HOME",
        "MODS_PYTHON",
    ]:
        env.pop(k, None)

    def run(*a):
        return subprocess.run(
            list(map(str, a)),
            env=env,
            cwd=home,
            timeout=45,
            capture_output=True,
            check=True,
            text=True,
        ).stdout.strip()

    try:
        print("Check", json.loads(run(source / "install.sh", "--check"))["verified"])
        assert (bin / "desktop-mods").resolve() == prev / "desktop-mods"
        print(
            "Selected", json.loads(run(source / "install.sh", "--offline"))["version"]
        )
        print(
            "Launcher",
            run(bin / "mods", "--version"),
            run(bin / "luna-ocr", "version"),
            run(bin / "skpaste", "--version"),
        )
        print("Identity", run(bin / "desktop-mods", "--version"))
        print("Catalog", len(json.loads(run(bin / "mods", "list", "--json"))))
        background = subprocess.Popen(
            [bin / "mods", "--background"], env=env, cwd=home, stderr=subprocess.PIPE
        )
        try:
            ready = home / ".local/share/desktop-mods/.ui-token"
            start = time.perf_counter()
            while (
                not ready.exists()
                and background.poll() is None
                and time.perf_counter() - start < 5
            ):
                time.sleep(0.005)
            assert ready.exists(), background.stderr.read(2500)
            print("Startup", round((time.perf_counter() - start) * 1000), "ms")
            run(bin / "mods", "_can-restart")
            run(bin / "mods", "settings", "screenshot-tools")
            assert (
                subprocess.run(
                    [bin / "mods", "_can-restart"],
                    env=env,
                    timeout=4,
                    capture_output=True,
                ).returncode
                != 0
            )
            run(
                bin / "mods",
                "screenshot",
                "actions",
                "--file",
                source / "shared/design/brand/lifeops-soft-compass.png",
            )
            print("Active window guard and palette request OK")
        finally:
            background.terminate()
            background.wait(timeout=6)
        assert run(bin / "mods", "_linux", "dot-traffic", "--help")
        assert subprocess.run([bin / "mods", "_linux", "../install.sh"], env=env,
                              capture_output=True, timeout=5).returncode != 0
        assert run(bin / "mods", "_linux", "dot-charge-telemetry", "stats", "--help")
        assert json.loads(run(prev.parent / "current/install.sh", "--check"))["verified"]
        old = (prev.parent / "current").resolve()
        (old / "README.md").write_text("damaged")
        assert subprocess.run([source / "install.sh", "--offline"], env=env,
                              capture_output=True, timeout=45).returncode != 0
        run(source / "install.sh", "--offline", "--repair")
        assert (old / "README.md").read_text() == "damaged"
        assert (prev.parent / "current").resolve() != old
        assert (prev.parent / "previous").resolve() == prev
        print("Repair preserved damaged version and last known good fallback")
        print("Rollback", run(source / "install.sh", "--rollback"))
        assert (bin / "desktop-mods").resolve() == prev / "desktop-mods"
        assert not (bin / "mods").is_symlink()
    except subprocess.CalledProcessError as e:
        print(e.cmd, e.stderr[:500], e.stdout[:500])
        raise


with tempfile.TemporaryDirectory() as d:
    home = p(d)
    env = dict(os.environ, HOME=d, XDG_CONFIG_HOME=str(home / ".config"),
               XDG_DATA_HOME=str(home / ".local/share"), XDG_STATE_HOME=str(home / ".local/state"))
    installation = json.loads(subprocess.check_output(
        [source / "install.sh", "--wsl-companion"], env=env, timeout=90))
    assert not installation["session_checked"] and not installation["refreshed"]
    executable = home / ".local/bin/desktop-mods"
    assert subprocess.check_output([executable, "--desktop-version"], text=True, env=env).strip() == (
        "Desktop Mods " + installation["version"])
    for relative in [".config/systemd", ".config/google-chrome", ".local/share/applications"]:
        assert not (home / relative).exists(), relative
    subprocess.run([sys.executable, p(__file__).with_name("browser_codex.py"), executable],
                   env=env, timeout=40, check=True)
    print("Packaged Linux WSL companion and isolated Codex handshake passed")
