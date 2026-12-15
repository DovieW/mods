package com.doview.androidmods.dictation

import android.graphics.Bitmap
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class DictationPhotoTest {
    @Test fun publishedShotIsReadableInScreenshotsAndLeavesPasteSourceIntact() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val resolver = context.contentResolver
        val dir = File(context.cacheDir, "dictation-camera").apply { mkdirs() }
        val file = File.createTempFile("shot-", ".jpg", dir)
        try {
            val bitmap = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888)
            file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it)) }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.media_file_provider", file)
            val photo = saveDictationPhoto(resolver, uri)
            try {
                val fields = arrayOf(MediaStore.Images.Media.RELATIVE_PATH, MediaStore.Images.Media.IS_PENDING)
                checkNotNull(resolver.query(photo, fields, null, null, null)).use {
                    assertTrue(it.moveToFirst())
                    assertEquals("Pictures/Screenshots/", it.getString(0))
                    assertEquals(0, it.getInt(1))
                }
                assertArrayEquals(file.readBytes(), resolver.openInputStream(photo)?.use { it.readBytes() })
                val choices = runBlocking { ImagePicker(context).choices(10, source = DockImageSource.SCREENSHOTS) }
                assertTrue(choices.any { it.getItemAt(0).uri == photo })
            } finally {
                resolver.delete(photo, null, null)
            }
        } finally {
            file.delete()
        }
    }
}
