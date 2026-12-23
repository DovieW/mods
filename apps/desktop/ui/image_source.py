"""Take a single snapshot without changing clipboard selection or history."""
from functools import cache
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile

from PySide6.QtCore import QBuffer, QIODevice
from PySide6.QtGui import QImage, QImageReader
from PySide6.QtWidgets import QApplication
from catalog import BIN, SCRIPTS, SYSTEM
from state import DATA, private


def current():
    image = QApplication.clipboard().image()
    if not image.isNull():
        return image.copy(), "Clipboard image"
    return QImage(), ""


@cache
def image_path_helper():
    return runpy.run_path(str(SCRIPTS / "dot-paste-image-path"))


def lookup(*, wayland):
    """Return the image, its display label and whether it came from history."""
    # A background Wayland client may have no Qt offer, or a cached one from
    # the previous focus. Read the live selection from the compositor first.
    data = image_path_helper()["read_wayland_image"]() if wayland else None
    if data is None:
        return (*history(), True)
    image = QImage.fromData(data)
    if image.isNull():
        raise ValueError("Could not decode the current clipboard image.")
    return image, "Clipboard image", False


def history():
    if SYSTEM == "windows":
        from windows import history_image
        return history_image(), "Windows clipboard history"
    legacy = image_path_helper()
    binary = BIN / "copyq"
    if not binary.is_file():
        binary = shutil.which("copyq")
    if not binary:
        raise ValueError("CopyQ unavailable.")
    content = subprocess.run([binary, "eval", "-"], input=legacy["COPYQ_IMAGE_SCRIPT"].encode(),
                             timeout=3, capture_output=True, check=True).stdout
    return QImage.fromData(content), "CopyQ history"


def read_file(path):
    reader = QImageReader(str(path))
    reader.setAutoTransform(True)
    image = reader.read()
    if image.isNull():
        raise ValueError("Cannot open the selected image. Try another format or a smaller image.")
    return image, "Selected file"


def encode(image):
    buffer = QBuffer()
    buffer.open(QIODevice.OpenModeFlag.WriteOnly)
    if image.isNull() or not image.save(buffer, "PNG"):
        raise ValueError("Could not prepare the image.")
    return bytes(buffer.data())


def stage(image):
    data = encode(image)
    if SYSTEM == "linux":
        legacy = image_path_helper()
        directory = legacy["image_cache_dir"]()
    else:
        directory = private(DATA / "images")
    path = directory / (hashlib.sha256(data).hexdigest()[:32] + ".png")
    if path.is_symlink():
        raise ValueError("Image staging location is unsafe.")
    if path.is_file() and path.read_bytes() == data:
        return path
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
        output.write(data)
    Path(output.name).replace(path)
    return path


def capture():
    if SYSTEM == "linux":
        from capture_settings import region
        data = region()
        if data is not None:
            return (QImage.fromData(data, "PNG"), "Region capture") if data else (QImage(), "")
    with tempfile.TemporaryDirectory() as temp:
        output = Path(temp) / "capture.png"
        if SYSTEM == "windows":
            raise ValueError("Choose a region on the Windows desktop.")
        run = subprocess.run(["flameshot", "gui", "--path", str(output), "--accept-on-select"],
                             env=dict(os.environ, QT_QPA_PLATFORM="wayland"), capture_output=True, timeout=300)
        if run.returncode or not output.is_file():
            return QImage(), ""
        return read_file(output)[0], "Region capture"
