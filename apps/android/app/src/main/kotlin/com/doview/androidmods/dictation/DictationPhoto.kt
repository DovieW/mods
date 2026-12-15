package com.doview.androidmods.dictation

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import androidx.annotation.RequiresApi

/** Publish only completed shots. Keep the original private paste URI independent of Gallery. */
@RequiresApi(29)
internal fun saveDictationPhoto(resolver: ContentResolver, source: Uri): Uri {
    val now = System.currentTimeMillis()
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, "Dictation-$now.jpg")
        put(MediaStore.Images.Media.DATE_TAKEN, now)
        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Screenshots/")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val photo = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
    try {
        checkNotNull(resolver.openInputStream(source)).use { input ->
            checkNotNull(resolver.openOutputStream(photo)).use { output ->
                check(input.copyTo(output) > 0)
            }
        }
        val ready = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
        check(resolver.update(photo, ready, null, null) == 1)
        return photo
    } catch (failure: Exception) {
        runCatching { resolver.delete(photo, null, null) }
        throw failure
    }
}
