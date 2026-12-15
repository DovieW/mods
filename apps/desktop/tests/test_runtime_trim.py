"""Keep both wheel layouts covered even when building on only one platform."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("runtime_trim", Path(__file__).parents[1] / "packaging/trim.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_windows_widget_runtime(tmp_path):
    site = tmp_path / "Lib/site-packages"
    retained = [
        "PySide6/Qt6Core.dll", "PySide6/Qt6Widgets.dll", "PySide6/QtGui.pyd",
        "PySide6/plugins/platforms/qwindows.dll", "PySide6/plugins/tls/qschannelbackend.dll",
        "PySide6/translations/qtbase_de.qm", "PySide6_Essentials.dist-info/licenses/LGPL",
    ]
    removed = [
        "PySide6/Qt6Quick.dll", "PySide6/QtQml.pyd", "PySide6/designer.exe",
        "PySide6/qml/QtQuick/qmldir", "PySide6/translations/designer_de.qm", "pip/__init__.py",
    ]
    for path in retained + removed:
        (site / path).parent.mkdir(parents=True, exist_ok=True)
        (site / path).touch()
    module.trim(tmp_path, windows=True)
    assert all((site / path).exists() for path in retained)
    assert not any((site / path).exists() for path in removed)
