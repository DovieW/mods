"""Reduce only the freshly staged, pinned desktop runtime before hashing."""
from pathlib import Path
import shutil


def remove(folder, *patterns):
    for pattern in patterns:
        for path in folder.glob(pattern):
            if path.is_symlink() or path.is_file():
                path.unlink()
            else:
                shutil.rmtree(path)


def trim(runtime: Path, windows: bool):
    stdlib = runtime / ("Lib" if windows else "lib/python3.14")
    packages = stdlib / "site-packages"
    side = packages / "PySide6"
    qt = side if windows else side / "Qt"
    if not (qt / "plugins/platforms").is_dir():
        raise ValueError("Unexpected Qt wheel layout")

    # Keep distribution metadata, licenses and the user's ability to replace Qt.
    remove(runtime, "include", "libs", "tcl", "Tools", "Scripts", "share/terminfo",
           "DLLs/tcl*.dll", "DLLs/tk*.dll", "DLLs/_tkinter.pyd")
    remove(stdlib, "idlelib", "tkinter", "turtledemo", "turtle.py", "ensurepip",
           "test", "lib-dynload/_tkinter.*", "config-*")
    remove(packages, "pip")
    if not windows:
        # The standalone interpreter embeds Python. Fail the build on a future
        # dynamic interpreter instead of accidentally loading the system copy.
        import subprocess
        dependencies = subprocess.check_output(["readelf", "-d", runtime / "bin/python3"])
        if b"libpython" not in dependencies:
            remove(runtime / "lib", "libpython*.so*")
        remove(runtime / "lib", "pkgconfig", "tcl*", "tk*", "itcl*", "libtcl*", "thread*")
        for item in (runtime / "bin").iterdir():
            if item.name not in {"python", "python3", "python3.14"}:
                item.unlink()

    remove(side, "include", "typesystems", "doc", "scripts", "*.pyi", "libpyside6qml*",
           "pyside6qml*.dll", "assistant*", "designer*", "linguist*", "lrelease*",
           "lupdate*", "qml*", "svgtoqml*", "rcc.exe", "uic.exe")
    remove(qt, "qml", "libexec", "metatypes", "plugins/designer", "plugins/qmltooling",
           "plugins/sqldrivers", "plugins/vectorimageformats", "plugins/imageformats/*qpdf.*",
           "plugins/platforminputcontexts/*qtvirtualkeyboardplugin*", "plugins/wayland-graphics-integration-server",
           "plugins/egldeviceintegrations", "plugins/platforms/libqeglfs*",
           "plugins/platforms/libqlinuxfb*", "plugins/platforms/libqvnc*",
           "plugins/platforms/libqminimalegl*", "plugins/platforms/libqvkkhrdisplay*")
    for item in (qt / "translations").glob("*.qm"):
        if not item.name.startswith("qtbase_"):
            item.unlink()

    bindings = {"Core", "DBus", "Gui", "Network", "Svg", "Widgets"}
    libraries = bindings | {"OpenGL", "PrintSupport", "SvgWidgets", "WaylandClient",
                            "WlShellIntegration", "XcbQpa", "Xml", "Concurrent"}
    for item in side.glob("Qt*.pyd" if windows else "Qt*.so"):
        if item.name.split(".")[0][2:] not in bindings:
            item.unlink()
    lib = qt if windows else qt / "lib"
    prefix = "Qt6" if windows else "libQt6"
    for item in lib.glob("Qt6*.dll" if windows else "libQt6*.so*"):
        if item.name.split(".")[0].removeprefix(prefix) not in libraries:
            item.unlink()
