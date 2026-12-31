"""Exercise the Win32 hook lifecycle on a disposable Windows test machine."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ui"))
from drag_windows import Listener

if __name__ == "__main__":
    listener = Listener()
    try:
        listener.update("Alt")
        assert listener.hook
        listener.update("Meta")
        assert listener.modifier == "Meta"
    finally:
        listener.stop()
    assert not listener.thread.is_alive()
    assert not listener.hook
