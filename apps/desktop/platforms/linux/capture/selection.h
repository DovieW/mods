// Use the frame taken at shortcut time. No second capture after the drag.
#pragma once
#include <QGuiApplication>
#include <QKeyEvent>
#include <QMouseEvent>
#include <QPainter>
#include <QRasterWindow>
#include <QScreen>
#include <QTimer>
#include <memory>
#include <vector>

struct Selection {
    const QImage &image;
    QRect desktop;
    double scale;
    QPoint origin;
    QRect rect;
    bool dragging = false;

    QRect pixels(QRect area) const
    {
        area.translate(-desktop.topLeft());
        const int x = qRound(area.x() * scale);
        const int y = qRound(area.y() * scale);
        return QRect(x, y, qRound((area.x() + area.width()) * scale) - x,
                     qRound((area.y() + area.height()) * scale) - y).intersected(image.rect());
    }
};

class Selector final : public QRasterWindow {
    Selection &selection;
    QRect area;

    void drag(QMouseEvent *event)
    {
        const QPoint point = area.topLeft() + event->position().toPoint();
        const QPoint start = selection.origin;
        selection.rect = QRect(qMin(start.x(), point.x()), qMin(start.y(), point.y()),
                               qAbs(point.x() - start.x()), qAbs(point.y() - start.y()))
                             .intersected(selection.desktop);
        for (auto *window : QGuiApplication::topLevelWindows())
            if (auto *view = dynamic_cast<Selector *>(window))
                view->update();
    }

    void paintEvent(QPaintEvent *) override
    {
        QPainter painter(this);
        const QRect size(QPoint(), this->size());
        painter.drawImage(size, selection.image, selection.pixels(area));
        const QRect crop = selection.rect.translated(-area.topLeft());
        painter.save();
        painter.setClipRegion(QRegion(size).subtracted(QRegion(crop)));
        painter.fillRect(size, QColor(9, 19, 32, 78));
        painter.restore();
        if (!crop.isEmpty()) {
            painter.setPen(QPen(QColor(110, 195, 255), 2));
            painter.drawRect(crop);
        }
    }

    void mousePressEvent(QMouseEvent *event) override
    {
        if (event->button() == Qt::RightButton) {
            QCoreApplication::exit(4);
        } else if (event->button() == Qt::LeftButton) {
            selection.origin = area.topLeft() + event->position().toPoint();
            selection.dragging = true;
            drag(event);
        }
    }

    void mouseMoveEvent(QMouseEvent *event) override
    {
        if (selection.dragging)
            drag(event);
    }

    void mouseReleaseEvent(QMouseEvent *event) override
    {
        if (event->button() != Qt::LeftButton || !selection.dragging)
            return;
        selection.dragging = false;
        drag(event);
        if (!selection.rect.isEmpty())
            QCoreApplication::exit(0);
    }

    void keyPressEvent(QKeyEvent *event) override
    {
        if (event->key() == Qt::Key_Escape)
            QCoreApplication::exit(4);
    }

public:
    Selector(QScreen *output, Selection &state) : selection(state), area(output->geometry())
    {
        setScreen(output);
        setTitle(QStringLiteral("Select a region • Esc to cancel"));
        setFlags(Qt::FramelessWindowHint | Qt::WindowStaysOnTopHint | Qt::Tool);
        setCursor(Qt::CrossCursor);
        setGeometry(area);
        QObject::connect(output, &QScreen::geometryChanged, [] { QCoreApplication::exit(4); });
    }
};

static int selectRegion(QImage &raw, double scale, QRect *chosen = nullptr)
{
    const auto screens = QGuiApplication::screens();
    QRect desktop;
    for (auto *screen : screens)
        desktop |= screen->geometry();
    if (desktop.isEmpty() || !(scale >= 0.5 && scale <= 8.0) ||
        qAbs(raw.width() - desktop.width() * scale) > 2 ||
        qAbs(raw.height() - desktop.height() * scale) > 2)
        return 3; // Unsupported output geometry. Use the existing region tool.
    Selection state{raw, desktop, scale, {}, {}};
    QObject::connect(qGuiApp, &QGuiApplication::screenAdded, [] { QCoreApplication::exit(4); });
    QObject::connect(qGuiApp, &QGuiApplication::screenRemoved, [] { QCoreApplication::exit(4); });
    QTimer::singleShot(300000, [] { QCoreApplication::exit(4); });
    std::vector<std::unique_ptr<Selector>> views;
    for (auto *screen : screens) {
        views.push_back(std::make_unique<Selector>(screen, state));
        views.back()->showFullScreen();
    }
    const int result = QGuiApplication::exec();
    views.clear();
    if (result != 0 || state.dragging || state.rect.isEmpty())
        return 4;
    if (chosen)
        *chosen = state.rect;
    raw = raw.copy(state.pixels(state.rect));
    return raw.isNull() ? 1 : 0;
}
