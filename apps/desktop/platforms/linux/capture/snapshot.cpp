// One user-initiated KWin capture. Restrict the KDE grant to this executable.
// The caller consumes a single PNG through an anonymous pipe.
#include "selection.h"
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusReply>
#include <QDBusUnixFileDescriptor>
#include <QDir>
#include <QElapsedTimer>
#include <QImage>
#include <QStandardPaths>
#include <QVariantMap>
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <png.h>
#include <poll.h>
#include <sys/stat.h>
#include <unistd.h>

static bool receive(int fd, QImage &image)
{
    QElapsedTimer timer;
    timer.start();
    auto *next = image.bits();
    qsizetype left = image.sizeInBytes();
    while (left > 0) {
        const auto remaining = 2000 - timer.elapsed();
        pollfd item{fd, POLLIN, 0};
        if (remaining <= 0 || poll(&item, 1, int(remaining)) <= 0)
            return false;
        const ssize_t n = read(fd, next, size_t(left));
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0)
            return false;
        next += n;
        left -= n;
    }
    return true;
}

// zlib spends far longer compressing photographic noise than transferring
// it. Sample adjacent pixels before encoding, without retaining another frame.
static int compression(const QImage &image)
{
    if (image.sizeInBytes() < 1024 * 1024)
        return 1;
    int changes = 0, total = 0;
    for (int y = 0; y < image.height(); y += 31) {
        const auto *row = reinterpret_cast<const QRgb *>(image.constScanLine(y));
        for (int x = 1; x < image.width(); x += 29) {
            changes += row[x] != row[x-1];
            ++total;
        }
    }
    return changes * 10 > total * 6 ? 0 : 1;
}

static bool encode(const QImage &image)
{
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    if (!png)
        return false;
    png_infop info = png_create_info_struct(png);
    if (!info || setjmp(png_jmpbuf(png))) {
        png_destroy_write_struct(&png, &info);
        return false;
    }
    png_init_io(png, stdout);
    png_set_IHDR(png, info, image.width(), image.height(), 8, PNG_COLOR_TYPE_RGBA,
                 PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
    png_set_compression_level(png, compression(image));
    png_set_filter(png, PNG_FILTER_TYPE_BASE, PNG_FILTER_NONE);
    png_write_info(png, info);
    for (int row = 0; row < image.height(); ++row)
        png_write_row(png, image.constScanLine(row));
    png_write_end(png, info);
    png_destroy_write_struct(&png, &info);
    return fflush(stdout) == 0;
}

int main(int argc, char **argv)
{

    struct stat output{};
    if (geteuid() == 0 || argc != 2 || fstat(STDOUT_FILENO, &output) || !S_ISFIFO(output.st_mode))
        return 2;
    const QByteArray mode(argv[1]);
    if (mode != "all" && mode != "monitor" && mode != "window" && mode != "region")
        return 2;
    std::unique_ptr<QCoreApplication> app;
    if (mode == "region")
        app = std::make_unique<QGuiApplication>(argc, argv);
    else
        app = std::make_unique<QCoreApplication>(argc, argv);
    const QDir data(QStandardPaths::writableLocation(QStandardPaths::GenericDataLocation));
    if (data.exists("desktop-mods/screenshot-tools.disabled"))
        return 2;
    const auto method = mode == "all" || mode == "region" ? "CaptureWorkspace" :
                        mode == "monitor" ? "CaptureActiveScreen" :
                        mode == "window" ? "CaptureActiveWindow" : nullptr;
    if (!method)
        return 2;
    QElapsedTimer timer;
    timer.start();
    int fds[2];
    if (pipe2(fds, O_CLOEXEC) != 0)
        return 1;
    auto request = QDBusMessage::createMethodCall("org.kde.KWin", "/org/kde/KWin/ScreenShot2",
                                                   "org.kde.KWin.ScreenShot2", method);
    const QVariantMap options{{"native-resolution", true}, {"include-decoration", true}};
    request << options << QVariant::fromValue(QDBusUnixFileDescriptor(fds[1]));
    close(fds[1]);
    const QDBusReply<QVariantMap> reply = QDBusConnection::sessionBus().call(request, QDBus::Block, 2000);
    if (!reply.isValid()) {
        fprintf(stderr, "KWin capture unavailable (%s).\n", qPrintable(reply.error().name()));
        return 3;
    }
    const auto values = reply.value();
    // Keep metadata out of the PNG. Only the launcher consumes this private pipe.
    const bool target = qEnvironmentVariableIsSet("MODS_CUE_TARGET");
    QRect area;
    if (target && mode == "window") {
        // Use the ID returned with the image, even if focus has already changed.
        auto query = QDBusMessage::createMethodCall("org.kde.KWin", "/KWin", "org.kde.KWin", "getWindowInfo");
        query << values.value("windowId").toString();
        const QDBusReply<QVariantMap> info = QDBusConnection::sessionBus().call(query, QDBus::Block, 60);
        if (info.isValid()) {
            const auto map = info.value();
            area = QRect(map.value("x").toInt(), map.value("y").toInt(),
                         map.value("width").toInt(), map.value("height").toInt());
        }
    }
    const int width = values.value("width").toInt();
    const int height = values.value("height").toInt();
    const int format = values.value("format").toInt();
    if (values.value("type").toString() != "raw" || format <= 0 || format >= QImage::NImageFormats ||
        width <= 0 || height <= 0 || width > 32768 || height > 32768 || qint64(width)*height > 64000000)
        return 1;
    QImage raw(width, height, QImage::Format(format));
    if (raw.isNull() || raw.bytesPerLine() != values.value("stride").toInt() || !receive(fds[0], raw))
        return 1;
    close(fds[0]);
    const auto captured = timer.elapsed();
    if (mode == "region") {
        const int result = selectRegion(raw, values.value("scale", 1).toDouble(), &area);
        if (result)
            return result;
        timer.restart();
    }
    if (target) {
        if (mode == "all")
            fprintf(stderr, "cue all\n");
        else if (mode == "monitor")
            fprintf(stderr, "cue screen %s\n", qPrintable(values.value("screen").toString()));
        else if (area.isValid())
            fprintf(stderr, "cue rect %d %d %d %d\n", area.x(), area.y(), area.width(), area.height());
    }
    const auto image = std::move(raw).convertToFormat(QImage::Format_RGBA8888);
    if (image.isNull() || !encode(image))
        return 1;
    fprintf(stderr, "Frame %lld ms, PNG %lld ms.\n", (long long)captured,
            (long long)(timer.elapsed() - (mode == "region" ? 0 : captured)));
    return 0;
}
