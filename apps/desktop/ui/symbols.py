"""Native theme icons and a palette-aware bundled fallback."""
from PySide6.QtCore import Qt, QByteArray
from PySide6.QtGui import QIcon, QPixmap, QPainter, QPalette
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import QApplication
from catalog import SHARED

NAMES = dict(zip(
    "user-home view-grid rating document-open-recent tools-wizard computer preferences-system utilities-system-monitor system-software-update camera-photo edit-paste input-keyboard preferences-desktop-keyboard battery network-wireless preferences-desktop-remote-desktop audio-volume-high mail-send internet-web-browser phone edit-find".split(),
    "house layout-grid star history sparkles monitor settings activity download camera clipboard keyboard command battery-charging wifi monitor-cog volume-2 send globe smartphone search".split()))
ACTIONS = dict(zip("actions capture extract-text ask ask-web translate markup edit crop redact path save send imagegen".split(),
                   "image scan-line scan-text bot globe languages pencil-ruler scaling crop blend clipboard-copy save send image-plus".split()))
CACHE = {}


def icon(name):
    if name in NAMES and QIcon.hasThemeIcon(name):
        return QIcon.fromTheme(name)
    palette = QApplication.palette()
    key = (name, palette.cacheKey())
    if key in CACHE:
        return CACHE[key]
    stem = NAMES.get(name, name)
    source = (SHARED / "design/icons" / f"{stem}.svg").read_text()
    symbol = QIcon()
    for mode, role in ((QIcon.Mode.Normal, QPalette.ColorRole.WindowText),
                       (QIcon.Mode.Selected, QPalette.ColorRole.HighlightedText)):
        color = palette.color(role).name()
        renderer = QSvgRenderer(QByteArray(source.replace("currentColor", color).encode()))
        image = QPixmap(48, 48)
        image.fill(Qt.GlobalColor.transparent)
        painter = QPainter(image)
        renderer.render(painter)
        painter.end()
        symbol.addPixmap(image, mode)
    CACHE[key] = symbol
    return symbol
