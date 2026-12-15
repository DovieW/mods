"""Shared native palette and control metrics."""

from PySide6.QtCore import Qt
from PySide6.QtGui import QColor, QPalette
from PySide6.QtWidgets import QApplication


def apply_theme(state):
    app = QApplication.instance()
    hints = app.styleHints()
    if app.style().objectName().lower() != "fusion":
        app.setStyle("Fusion")
    hints.setColorScheme(
        {"dark": Qt.ColorScheme.Dark, "light": Qt.ColorScheme.Light}.get(
            state.get("theme", "system"), Qt.ColorScheme.Unknown
        )
    )
    if not app.property("modsTheme"):
        hints.colorSchemeChanged.connect(paint)
        app.setProperty("modsTheme", True)
    paint(
        {"dark": Qt.ColorScheme.Dark, "light": Qt.ColorScheme.Light}.get(
            state.get("theme"), hints.colorScheme()
        )
    )


def paint(scheme):
    dark = scheme == Qt.ColorScheme.Dark
    bg, surface, hover, line, text, muted, accent, selected, ok, error = (
        (
            "#0d1117",
            "#161b22",
            "#21262d",
            "#30363d",
            "#e6edf3",
            "#8b949e",
            "#58a6ff",
            "#193452",
            "#3fb950",
            "#ff7b72",
        )
        if dark
        else (
            "#ffffff",
            "#f6f8fa",
            "#eaeef2",
            "#d0d7de",
            "#1f2328",
            "#59636e",
            "#0969da",
            "#ddf4ff",
            "#1a7f37",
            "#cf222e",
        )
    )
    palette = QPalette()
    for role, value in dict(
        Window=bg,
        Base=bg,
        AlternateBase=surface,
        Button=surface,
        Text=text,
        ButtonText=text,
        WindowText=text,
        Highlight="#1f6feb",
        HighlightedText="#ffffff",
        Link=accent,
        ToolTipBase=surface,
        ToolTipText=text,
        PlaceholderText=muted,
        Accent=accent,
    ).items():
        palette.setColor(getattr(QPalette.ColorRole, role), QColor(value))
    for role in (QPalette.Text, QPalette.WindowText, QPalette.ButtonText):
        palette.setColor(QPalette.Disabled, role, QColor(muted))
    QApplication.setPalette(palette)
    QApplication.instance().setStyleSheet(f"""
    QPushButton,QLineEdit,QComboBox,QPlainTextEdit,QListWidget,QTableWidget,QSpinBox {{
      border:1px solid {line}; border-radius:6px; padding:5px 9px; background:{surface};
    }}
    QPushButton,QComboBox,QLineEdit {{min-height:1.4em}}
    QPushButton:hover:enabled,QListWidget::item:hover {{background:{hover}}}
    QPushButton[primary=true] {{color:white;background:#1f6feb;border-color:#1f6feb}}
    QPushButton[primary=true]:hover:enabled {{background:#1158c7}}
    QPushButton:focus,QLineEdit:focus,QComboBox:focus,QPlainTextEdit:focus,QListWidget:focus,QTableWidget:focus {{border-color:{accent}}}
    QListWidget::item {{padding:6px;border-radius:4px}}
    QListWidget::item:selected {{background:{selected};color:{text}}}
    QCheckBox {{spacing:8px;padding:4px 0}}
    QCheckBox::indicator {{width:16px;height:16px}}
    QCheckBox::indicator:unchecked {{background:{surface};border:1px solid {muted};border-radius:4px}}
    QScrollArea {{border:0}}
    QLabel#muted {{color:{muted}}}
    QLabel#success {{color:{ok}}}
    QLabel#error {{color:{error}}}
    """)
