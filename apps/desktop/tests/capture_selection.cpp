// Render a synthetic frame on Qt's offscreen platform. No desktop grant needed.
#include "../platforms/linux/capture/selection.h"
#include <QTest>
#include <cassert>

int main(int argc, char **argv)
{
    qputenv("QT_QPA_PLATFORM", "offscreen");
    QGuiApplication app(argc, argv);
    QImage frame(app.primaryScreen()->size(), QImage::Format_ARGB32);
    frame.fill(QColor(50, 90, 115));
    frame.setPixelColor(50, 90, QColor(110, 30, 15));
    Selection scaled{frame, QRect(-10, -20, 100, 100), 1.75, {}, {}};
    assert(scaled.pixels(QRect(0, 0, 40, 60)) == QRect(18, 35, 70, 105));
    const auto copy = frame;
    QTimer::singleShot(20, [] {
        QTest::keyClick(QGuiApplication::topLevelWindows().first(), Qt::Key_Escape);
    });
    assert(selectRegion(frame, 1) == 4 && frame == copy);
    QTimer::singleShot(20, [] {
        auto *view = QGuiApplication::topLevelWindows().first();
        QTest::mousePress(view, Qt::LeftButton, Qt::NoModifier, QPoint(280, 90));
        QTest::mouseMove(view, QPoint(50, 200));
        QTest::mouseRelease(view, Qt::LeftButton, Qt::NoModifier, QPoint(50, 200));
    });
    QRect selected;
    assert(selectRegion(frame, 1, &selected) == 0);
    assert(selected == QRect(50, 90, 230, 110));
    assert(frame == copy.copy(50, 90, 230, 110));
}
