// KWin supplies activation on Wayland. Never request an image or send it over D-Bus.
registerShortcut("mods-image-actions", "Image Actions", "", function () {
    callDBus("io.github.doview.mods", "/Mods", "io.github.doview.mods", "imageActions");
});
