package com.doview.androidmods.dictation

import android.content.ClipData
import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal data class DockImageSource(val id: String, val label: String, val tree: Uri? = null) {
    val usesClipboard get() = this == RECENT || this == CLIPBOARD || this == CLIPBOARD_ONLY

    companion object {
        val RECENT = DockImageSource("recent", "Combined recent images")
        val CLIPBOARD = DockImageSource("clipboard", "Clipboard & screenshots")
        val CAMERA = DockImageSource("camera", "Camera roll")
        val SCREENSHOTS = DockImageSource("screenshots", "Screenshots")
        val CLIPBOARD_ONLY = DockImageSource("clipboard-only", "Clipboard image")
        val builtIns = listOf(RECENT, CLIPBOARD, CAMERA, SCREENSHOTS, CLIPBOARD_ONLY)
    }
}

internal data class RecentMediaImage(val clip: ClipData, val addedAt: Long)

/** Combined recent uses capture time. MediaStore can index an older photo after a screenshot. */
internal fun <T> recentOrder(media: List<Pair<T, Long>>, clipboard: Pair<T, Long>?): List<T> =
    (media + listOfNotNull(clipboard)).sortedByDescending { it.second }.map { it.first }

internal fun captureTime(taken: Long, addedSeconds: Long): Long =
    if (taken > 0) taken else addedSeconds * 1000

internal class ImagePicker(private val context: Context) {
    suspend fun recentMedia(limit: Int): List<RecentMediaImage> = withContext(Dispatchers.IO) {
        val images = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        runCatching {
            context.contentResolver.query(
                images,
                arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.MIME_TYPE, MediaStore.MediaColumns.DATE_ADDED),
                Bundle().apply {
                    putString("android:query-arg-sql-sort-order", "date_added DESC, _id DESC")
                    putInt("android:query-arg-limit", limit)
                },
                null,
            )?.use { cursor ->
                buildList {
                    while (size < limit && cursor.moveToNext()) {
                        val uri = ContentUris.withAppendedId(images, cursor.getLong(0))
                        val clip = ClipData("Recent image", arrayOf(cursor.getString(1) ?: "image/*"), ClipData.Item(uri))
                        add(RecentMediaImage(clip, cursor.getLong(2) * 1000))
                    }
                }
            }.orEmpty()
        }.getOrDefault(emptyList())
    }

    suspend fun choices(
        limit: Int, clipboard: ClipData? = null, source: DockImageSource = DockImageSource.CLIPBOARD,
    ): List<ClipData> = withContext(Dispatchers.IO) {
        if (source == DockImageSource.CLIPBOARD_ONLY) return@withContext listOfNotNull(clipboard)
        source.tree?.let { return@withContext folderImages(context.contentResolver, it, limit) }
        val images = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        // Bound the extra candidates considered for delayed indexing and duplicate clipboard URIs.
        val scanLimit = if (source.usesClipboard) maxOf(32, limit) else limit
        val media = runCatching {
            val location = if (Build.VERSION.SDK_INT >= 29) MediaStore.MediaColumns.RELATIVE_PATH
                else MediaStore.MediaColumns.DATA
            val camera = if (Build.VERSION.SDK_INT >= 29) "DCIM/%" else "%/DCIM/%"
            val (selection, args) = when (source) {
                DockImageSource.CLIPBOARD, DockImageSource.SCREENSHOTS -> "$location LIKE ?" to arrayOf("%Screenshot%")
                DockImageSource.CAMERA -> "$location LIKE ? AND $location NOT LIKE ?" to arrayOf(camera, "%Screenshot%")
                else -> "($location LIKE ? OR $location LIKE ?)" to arrayOf("%Screenshot%", camera)
            }
            context.contentResolver.query(
                images,
                arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.MIME_TYPE,
                    MediaStore.Images.ImageColumns.DATE_TAKEN, MediaStore.MediaColumns.DATE_ADDED),
                Bundle().apply {
                    putString("android:query-arg-sql-selection", selection)
                    putStringArray("android:query-arg-sql-selection-args", args)
                    putString("android:query-arg-sql-sort-order", "date_added DESC, _id DESC")
                    putInt("android:query-arg-limit", scanLimit)
                },
                null,
            )?.use { cursor ->
                buildList {
                    while (size < scanLimit && cursor.moveToNext()) {
                        val clip = ClipData("Recent image", arrayOf(cursor.getString(1) ?: "image/png"),
                            ClipData.Item(ContentUris.withAppendedId(images, cursor.getLong(0))))
                        add(clip to captureTime(cursor.getLong(2), cursor.getLong(3)))
                    }
                }
            }.orEmpty()
        }.getOrDefault(emptyList())
        val ordered = if (source.usesClipboard) {
            recentOrder(media, clipboard?.let { it to it.description.timestamp })
        } else media.map { it.first }
        ordered.distinctBy { it.getItemAt(0).uri }.take(limit)
    }
}
