package com.doview.androidmods.dictation

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.pm.ProviderInfo
import android.database.MatrixCursor
import android.net.Uri
import android.provider.DocumentsContract
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class FolderImagesTest {
    @Test fun picksNewestImagesAndKeepsTheirTreeGrantUris() = runBlocking {
        val authority = "test.image.folders"
        val tree = DocumentsContract.buildTreeDocumentUri(authority, "album")
        val provider = object : ContentProvider() {
            override fun onCreate() = true
            override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
                selectionArgs: Array<out String>?, sortOrder: String?): MatrixCursor {
                assertEquals(DocumentsContract.buildChildDocumentsUriUsingTree(tree, "album"), uri)
                return MatrixCursor(requireNotNull(projection)).apply {
                    addRow(arrayOf<Any>("first", "image/jpeg", 1))
                    addRow(arrayOf<Any>("movie", "video/mp4", 9))
                    addRow(arrayOf<Any>("second", "image/png", 2))
                    addRow(arrayOf<Any>("third", "image/webp", 3))
                }
            }
            override fun getType(uri: Uri): String? = null
            override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = error("read only")
            override fun insert(uri: Uri, values: ContentValues?): Uri = error("read only")
            override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = error("read only")
        }
        provider.attachInfo(InstrumentationRegistry.getInstrumentation().targetContext, ProviderInfo().apply {
            this.authority = authority
        })
        val clips = folderImages(ContentResolver.wrap(provider), tree, limit = 2)
        assertEquals(listOf("third", "second").map { DocumentsContract.buildDocumentUriUsingTree(tree, it) },
            clips.map { it.getItemAt(0).uri })
        assertEquals(listOf("image/webp", "image/png"), clips.map { it.description.getMimeType(0) })
    }
}
