package com.doview.androidmods.history

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import java.io.File
import java.util.UUID
import androidx.paging.PagingSource
import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HistoryDatabaseTest {
    @Test
    fun searchFollowsDatabaseWritesAndPins() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, HistoryDatabase::class.java).build()
        try {
            val history = db.entries()
            val pinned = history.add(HistoryEntry(text = "Morning dictation", createdAt = 1))
            history.add(HistoryEntry(text = "Remember to call דוב", createdAt = 2))
            history.pin(pinned, true)
            assertEquals("Morning dictation", page(history.page()).first().text)
            assertEquals(listOf("Remember to call דוב"), page(history.search("\"דוב*\"")).map { it.text })
            history.delete(pinned)
            assertEquals(emptyList<String>(), page(history.search("\"Morning*\"")).map { it.text })
        } finally {
            db.close()
        }
    }

    @Test
    fun deletingTranscriptRemovesItsRunButKeepsStandaloneRuns() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, HistoryDatabase::class.java).build()
        try {
            val id = db.entries().add(HistoryEntry(text = "Dictated example"))
            val linked = DictationRunTrace("example.editor").apply {
                step("Text inserted", "12 characters")
                outcome = "Dictated"
            }.snapshot().copy(entryId = id)
            val canceled = DictationRunTrace("example.editor").apply { outcome = "Canceled" }.snapshot()
            db.runs().add(linked)
            db.runs().add(canceled)
            assertEquals("Text inserted", db.runs().forTranscript(id)?.steps()?.single()?.name)
            db.entries().delete(id)
            assertEquals(null, db.runs().forTranscript(id))
            val runs = db.runs().page().load(PagingSource.LoadParams.Refresh(null, 25, false))
            assertEquals(listOf(canceled), (runs as PagingSource.LoadResult.Page).data)
        } finally {
            db.close()
        }
    }

    @Test
    fun legacyHistoryImportsPinsAndAdoptsAudioOnce() = runBlocking {
        val base = InstrumentationRegistry.getInstrumentation().targetContext
        val id = UUID.randomUUID().toString()
        val root = File(base.cacheDir, id).apply { mkdir() }
        val databases = File(root, "databases").apply { mkdir() }
        val legacyAudio = File(root, "dictate_history").apply { mkdir() }
        val audio = File(legacyAudio, "51.wav").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        val context = object : ContextWrapper(base) {
            override fun getApplicationContext(): Context = this
            override fun getFilesDir(): File = root
            override fun getDatabasePath(name: String): File = File(databases, name)
            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences =
                base.getSharedPreferences("$id-$name", mode)
        }
        SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath("dictate_history"), null).use { legacy ->
            legacy.execSQL("CREATE TABLE dictate_history (_id INTEGER PRIMARY KEY, text TEXT, createdAt INTEGER, pinned INTEGER, audioPath TEXT, failed INTEGER)")
            legacy.execSQL("INSERT INTO dictate_history VALUES (51, 'Saved example', 1234, 1, ?, 0)", arrayOf(audio.path))
            legacy.execSQL("INSERT INTO dictate_history VALUES (52, 'Missing audio example', 1235, 0, '/outside.wav', 0)")
        }
        val history = DictationHistory(context)
        history.prepare()
        history.prepare()
        val copied = Room.databaseBuilder(context, HistoryDatabase::class.java, "mods-dictation-history.db").build()
        try {
            val entries = page(copied.entries().page())
            assertEquals(listOf(51L, 52L), entries.map { it.legacyId })
            assertEquals(audio.canonicalFile, history.audioFile(entries.first().audio))
            assertEquals(null, entries.last().audio)
        } finally {
            copied.close()
        }
    }

    private suspend fun page(source: PagingSource<Int, HistoryEntry>): List<HistoryEntry> {
        val loaded = source.load(PagingSource.LoadParams.Refresh(null, 25, false))
        return (loaded as PagingSource.LoadResult.Page).data
    }
}
