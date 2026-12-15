package com.doview.androidmods.dictation

import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.PriorityQueue
import java.util.UUID

internal class ImageFolders(context: Context, private val grants: Mutex, private val usedByVault: (Uri) -> Boolean) {
    private val prefs = context.getSharedPreferences("dictation-image-folders", Context.MODE_PRIVATE)
    private val resolver = context.contentResolver
    private fun load() = prefs.all.map { (uri, label) ->
        DockImageSource("folder-" + UUID.nameUUIDFromBytes(uri.toByteArray()), label.toString(), Uri.parse(uri))
    }.sortedWith(compareBy({ it.label.lowercase() }, { it.id }))
    private val folders = MutableStateFlow(load())
    val sources = folders.asStateFlow()

    suspend fun add(tree: Uri) = withContext(Dispatchers.IO) {
        grants.withLock {
            require(DocumentsContract.isTreeUri(tree))
            val root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
            val name = resolver.query(root, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            } ?: error("Folder is unavailable")
            resolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            check(prefs.edit().putString(tree.toString(), name).commit())
            folders.value = load()
        }
    }

    suspend fun remove(tree: Uri) = withContext(Dispatchers.IO) {
        grants.withLock {
            check(prefs.edit().remove(tree.toString()).commit())
            folders.value = load()
            if (!usedByVault(tree) && resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission }) {
                resolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }
    }
}

private data class FolderImage(val id: String, val mime: String, val modified: Long)

internal suspend fun folderImages(resolver: ContentResolver, tree: Uri, limit: Int): List<ClipData> {
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    val order = compareBy(FolderImage::modified, FolderImage::id)
    val newest = PriorityQueue(order)
    val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_LAST_MODIFIED)
    val job = currentCoroutineContext()
    resolver.query(children, columns, null, null, null)?.use { cursor ->
        while (cursor.moveToNext()) {
            job.ensureActive()
            val mime = cursor.getString(1) ?: continue
            if (!mime.startsWith("image/")) continue
            newest.add(FolderImage(cursor.getString(0), mime, cursor.getLong(2)))
            if (newest.size > limit) newest.remove()
        }
    } ?: error("Folder is unavailable")
    return newest.sortedWith(order.reversed()).map {
        ClipData("Folder image", arrayOf(it.mime), ClipData.Item(DocumentsContract.buildDocumentUriUsingTree(tree, it.id)))
    }
}
