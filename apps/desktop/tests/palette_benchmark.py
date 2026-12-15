"""Disposable offscreen measurements. Never attach to the user's display or history."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def summary(samples):
    import statistics
    return {"samples": len(samples), "p50_ms": round(statistics.median(samples), 2),
            "p95_ms": round(statistics.quantiles(samples, n=20, method="inclusive")[18], 2)}


def benchmark(root):
    # A child process includes Qt imports, initialization, layout and presentation.
    with tempfile.TemporaryDirectory() as home:
        env = dict(os.environ, HOME=home, USERPROFILE=home, XDG_RUNTIME_DIR=home, LOCALAPPDATA=home,
                   XDG_DATA_HOME=home, XDG_CONFIG_HOME=home, XDG_STATE_HOME=home,
                   QT_QPA_PLATFORM="offscreen", MODS_CONFIG_HOME=home)
        runtime = root / ("runtime/python.exe" if os.name == "nt" else "runtime/bin/python3")
        cold, warm, dispatch = [], [], []
        for _ in range(10):
            start = time.perf_counter_ns()
            child = subprocess.Popen([str(runtime) if runtime.is_file() else sys.executable, "-I", "-B",
                                      str(Path(__file__).resolve()), str(root), "--sample"],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True)
            first = child.stdout.readline()
            cold.append((time.perf_counter_ns() - start) / 1e6)
            rest, errors = child.communicate(timeout=20)
            if child.returncode or not first:
                raise ValueError(errors[:700])
            report = json.loads(rest)
            warm.extend(report["warm"])
            dispatch.extend(report["dispatch"])
    print(json.dumps({"cold": summary(cold), "warm": summary(warm), "dispatch": summary(dispatch),
                      "fixture": "offscreen 1920x1080 RGB, no network, simulated clipboard"}))


def sample(root):
    sys.path.insert(0, str(root / "ui"))
    from PySide6.QtGui import QColor, QImage
    from PySide6.QtWidgets import QApplication
    from desktop import Desktop, State
    import image_source
    application = QApplication(["Desktop Mods benchmark"])
    desktop = Desktop(State())
    image = QImage(1920, 1080, QImage.Format.Format_RGB32)
    image.fill(QColor("teal"))
    image_source.current = lambda: (image.copy(), "Fixture")
    warm, dispatch = [], []
    for index in range(11):
        start = time.perf_counter_ns()
        desktop.present("screenshot actions", [])
        application.processEvents()
        elapsed = (time.perf_counter_ns() - start) / 1e6
        if not index:
            print("ready", flush=True)
        else:
            warm.append(elapsed)
        assert desktop.images.palette.isVisible()
        start = time.perf_counter_ns()
        desktop.images.palette.reject()
        application.processEvents()
        dispatch.append((time.perf_counter_ns() - start) / 1e6)
    print(json.dumps({"warm": warm, "dispatch": dispatch}))


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
    (sample if "--sample" in sys.argv else benchmark)(root)
