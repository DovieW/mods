package com.doview.androidmods.platform

internal enum class ImagePaste {
    REQUESTED, UNAVAILABLE, NO_EDITOR, COPIED, UNCERTAIN
}

internal enum class ImageRoute { WAIT, KEYBOARD, ACCESSIBILITY }

// Only wait for the editor to become ready. Never retry a dispatched paste.
// A missing MIME list does not tell us whether the ChatGPT Paste menu is available.
internal fun imageRoute(
    chatGpt: Boolean, focused: Boolean, keyboardConnected: Boolean, acceptsMime: Boolean,
    hasPasteAction: Boolean, lastCheck: Boolean,
): ImageRoute = when {
    focused && keyboardConnected && acceptsMime -> ImageRoute.KEYBOARD
    chatGpt && !lastCheck && (!focused || !hasPasteAction) -> ImageRoute.WAIT
    chatGpt && focused && keyboardConnected && !hasPasteAction -> ImageRoute.KEYBOARD
    else -> ImageRoute.ACCESSIBILITY
}
