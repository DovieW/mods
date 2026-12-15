package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.graphics.Bitmap
import android.os.Build
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

internal suspend fun captureWindowJpeg(service: AccessibilityService, window: Destination?, maxEdge: Int = 900, maxBytes: Int = 160_000, quality: Int = 66): ByteArray? {
    if (Build.VERSION.SDK_INT < 34 || !service.screenAllowed() || window == null || window.windowId < 0 ||
        service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
    ) return null
    return withTimeoutOrNull(650) {
        suspendCancellableCoroutine { result ->
            try {
                service.takeScreenshotOfWindow(window.windowId, Dispatchers.Default.asExecutor(),
                    object : AccessibilityService.TakeScreenshotCallback {
                        override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                            val image = screenshot.hardwareBuffer.use { buffer ->
                                if (!result.isActive) return
                                if (!service.screenAllowed()) return@use null
                                runCatching {
                                    val bitmap = Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)
                                        ?: return@runCatching null
                                    try { windowJpeg(bitmap, maxEdge, maxBytes, quality) } finally { bitmap.recycle() }
                                }.getOrNull()
                            }
                            result.resume(image.takeIf { service.screenAllowed() })
                        }

                        override fun onFailure(errorCode: Int) { result.resume(null) }
                    },
                )
            } catch (_: SecurityException) {
                result.resume(null)
            } catch (_: IllegalStateException) {
                result.resume(null)
            }
        }
    }
}

internal fun windowJpeg(source: Bitmap, maxEdge: Int = 900, maxBytes: Int = 160_000, quality: Int = 66): ByteArray? {
    val copy = source.copy(Bitmap.Config.ARGB_8888, false) ?: return null
    val ratio = (maxEdge.toFloat() / maxOf(copy.width, copy.height)).coerceAtMost(1f)
    val scaled = if (ratio < 1f) Bitmap.createScaledBitmap(
        copy, (copy.width * ratio).roundToInt().coerceAtLeast(1), (copy.height * ratio).roundToInt().coerceAtLeast(1), true,
    ) else copy
    return try {
        val output = ByteArrayOutputStream()
        if (scaled.compress(Bitmap.CompressFormat.JPEG, quality, output) && output.size() <= maxBytes) {
            output.toByteArray()
        } else null
    } finally {
        if (scaled !== copy) scaled.recycle()
        copy.recycle()
    }
}
