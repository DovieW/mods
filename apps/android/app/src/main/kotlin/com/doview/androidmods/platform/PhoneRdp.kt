package com.doview.androidmods.platform

import android.view.accessibility.AccessibilityWindowInfo
import com.doview.androidmods.core.remotesend.WINDOWS_APP
import com.doview.androidmods.core.remotesend.phoneRdpSurface

// Inspect the native client's controls only. The remote editor is checked on Windows.
internal fun Composer.livePhoneRdp(expected: Destination): Boolean {
    if (expected.packageName != WINDOWS_APP) return false
    val window = appWindow() ?: return false
    if (!window.isFocused || window.id != expected.windowId ||
        window.type != AccessibilityWindowInfo.TYPE_APPLICATION || window.isInPictureInPictureMode) return false
    val node = window.root ?: return false
    if (node.windowId != expected.windowId || node.packageName?.toString() != WINDOWS_APP) return false
    val ids = Composer.nodes(node, 96).mapNotNull { child ->
        if (child.packageName?.toString() == WINDOWS_APP) child.viewIdResourceName?.substringAfterLast('/') else null
    }.toSet()
    return phoneRdpSurface(expected.packageName, ids)
}

// A remote editor is rendered as pixels. Windows App accepts Android keyboard
// input without exposing the underlying Windows field as an editable node.
internal enum class RdpInput { UNAVAILABLE, REQUESTED, UNCERTAIN }

internal fun Composer.pasteInRdp(service: android.accessibilityservice.AccessibilityService, target: Destination, text: String): RdpInput {
    if (android.os.Build.VERSION.SDK_INT < 33 || text.isBlank() || text.length > 100_000 ||
        !livePhoneRdp(target) || passwordFocused()) return RdpInput.UNAVAILABLE
    val ime = service.inputMethod ?: return RdpInput.UNAVAILABLE
    val editor = ime.currentInputEditorInfo ?: return RdpInput.UNAVAILABLE
    if (editor.packageName != WINDOWS_APP || editor.privateInput()) return RdpInput.UNAVAILABLE
    val connection = ime.currentInputConnection ?: return RdpInput.UNAVAILABLE
    if (!livePhoneRdp(target) || passwordFocused()) return RdpInput.UNAVAILABLE
    return try {
        connection.commitText(text, 1, null)
        RdpInput.REQUESTED
    } catch (_: RuntimeException) {
        // The client might have received the text. Never replay it.
        RdpInput.UNCERTAIN
    }
}

private fun android.view.inputmethod.EditorInfo.privateInput(): Boolean {
    val variation = inputType and android.text.InputType.TYPE_MASK_VARIATION
    return when (inputType and android.text.InputType.TYPE_MASK_CLASS) {
        android.text.InputType.TYPE_CLASS_TEXT -> variation in setOf(
            android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD,
            android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
            android.text.InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
        )
        android.text.InputType.TYPE_CLASS_NUMBER -> variation == android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD
        else -> false
    }
}
