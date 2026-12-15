package com.doview.androidmods.actions

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import com.doview.androidmods.platform.captureWindowJpeg
import com.doview.androidmods.platform.windowJpeg
import com.doview.androidmods.platform.Destination
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class ActionImage(val dataUrl: String)

internal suspend fun captureActionWindow(service: AccessibilityService, window: Destination?): ActionImage? =
    captureWindowJpeg(service, window)?.let(::actionImage)

private fun actionImage(jpeg: ByteArray) = ActionImage("data:image/jpeg;base64," + Base64.encodeToString(jpeg, Base64.NO_WRAP))

internal suspend fun readActionImage(context: Context, uri: Uri): ActionImage? = withContext(Dispatchers.IO) {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    if (longest <= 0) return@withContext null
    var sample = 1
    while (longest / sample > 1_800) sample *= 2
    val bitmap = resolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    } ?: return@withContext null
    try { windowJpeg(bitmap)?.let(::actionImage) } finally { bitmap.recycle() }
}
