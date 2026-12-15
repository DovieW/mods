package com.doview.androidmods.history

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.PagingSource
import androidx.room.Dao
import androidx.room.AutoMigration
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Fts4
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.withTransaction
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SimpleSQLiteQuery
import dev.patrickgold.florisboard.dictate.audio.AudioEncode
import java.io.File
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
@Entity(indices = [Index(value = ["legacyId"], unique = true), Index(value = ["pinned", "createdAt", "id"])])
data class HistoryEntry(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val text: String,
    val createdAt: Long = System.currentTimeMillis(),
    val pinned: Boolean = false,
    val audio: String? = null,
    val failed: Boolean = false,
    val legacyId: Long? = null,
    val originalText: String? = null,
)

@Fts4(contentEntity = HistoryEntry::class, tokenizer = "unicode61")
@Entity
data class HistorySearch(val text: String)

@Dao
interface HistoryDao {
    @Query("SELECT * FROM HistoryEntry ORDER BY pinned DESC, createdAt DESC, id DESC")
    fun page(): PagingSource<Int, HistoryEntry>

    @Query("""
        SELECT h.* FROM HistoryEntry h JOIN HistorySearch s ON h.id = s.rowid
        WHERE HistorySearch MATCH :query ORDER BY h.pinned DESC, h.createdAt DESC, h.id DESC
    """)
    fun search(query: String): PagingSource<Int, HistoryEntry>

    @Query("SELECT * FROM HistoryEntry WHERE id > :after ORDER BY id LIMIT 64")
    suspend fun exportPage(after: Long): List<HistoryEntry>

    @Query("SELECT * FROM HistoryEntry WHERE id = :id")
    suspend fun get(id: Long): HistoryEntry?

    @Query("SELECT text FROM HistoryEntry WHERE failed = 0 AND trim(text) != '' ORDER BY id DESC LIMIT :limit")
    suspend fun recentTexts(limit: Int): List<String>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun add(entry: HistoryEntry): Long

    @Query("UPDATE HistoryEntry SET pinned = :pinned WHERE id = :id")
    suspend fun pin(id: Long, pinned: Boolean)

    @Query("DELETE FROM HistoryEntry WHERE id = :id")
    suspend fun delete(id: Long)
}

@Database(
    entities = [HistoryEntry::class, HistorySearch::class, DictationRunEntry::class, PasteFailureScreenshot::class],
    version = 6, exportSchema = true, autoMigrations = [AutoMigration(from = 1, to = 2), AutoMigration(from = 5, to = 6),
        AutoMigration(from = 4, to = 5, spec = PasteFailureMigration::class)],
)
abstract class HistoryDatabase : RoomDatabase() {
    abstract fun entries(): HistoryDao
    abstract fun runs(): DictationRunsDao
}

class PasteFailureMigration : androidx.room.migration.AutoMigrationSpec {
    override fun onPostMigrate(db: SupportSQLiteDatabase) {
        db.execSQL("""UPDATE DictationRunEntry SET pasteFailed = 1 WHERE outcome = 'Insertion unavailable'
            OR instr(timeline, '"name":"Insertion unavailable"') > 0
            OR instr(timeline, '"name":"Insertion stopped"') > 0
            OR instr(timeline, '"name":"Insertion could not be verified"') > 0""")
    }
}

internal val actionHistoryMigration = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE DictationRunEntry ADD COLUMN instantAction INTEGER NOT NULL DEFAULT 0")
        db.execSQL("""
            UPDATE DictationRunEntry SET instantAction = 1
            WHERE instr(timeline, '"name":"Instant Actions enabled"') > 0
                OR instr(timeline, '"name":"Exact device command"') > 0
                OR instr(timeline, '"name":"Final routing started"') > 0
        """.trimIndent())
        db.execSQL("CREATE INDEX index_DictationRunEntry_instantAction_startedAt_id ON DictationRunEntry (instantAction, startedAt, id)")
    }
}

internal val openingSpeechMigration = object : Migration(3, 4) {
    override fun migrate(db: SupportSQLiteDatabase) {
        var after = Long.MIN_VALUE
        val select = "SELECT rowid, timeline FROM DictationRunEntry WHERE rowid > ? AND instantAction = 1 ORDER BY rowid LIMIT 64"
        db.compileStatement("UPDATE DictationRunEntry SET instantAction = 0 WHERE rowid = ?").use { update ->
            while (true) {
                val before = after
                val unqualified = mutableListOf<Long>()
                db.query(SimpleSQLiteQuery(select, arrayOf(after))).use { cursor ->
                    while (cursor.moveToNext()) {
                        after = cursor.getLong(0)
                        val timeline = cursor.getString(1)
                        val steps = try {
                            Json.decodeFromString<List<DictationRunStep>>(timeline)
                        } catch (_: IllegalArgumentException) {
                            null
                        }
                        if (steps?.savedOpeningSpeech() == null) unqualified += after
                    }
                }
                if (after == before) break
                for (row in unqualified) {
                    update.bindLong(1, row)
                    update.executeUpdateDelete()
                }
            }
        }
    }
}

class DictationHistory(private val context: Context) {
    private val db by lazy {
        Room.databaseBuilder(context, HistoryDatabase::class.java, "mods-dictation-history.db")
            .addMigrations(actionHistoryMigration, openingSpeechMigration).build()
    }
    private val migration = Mutex()
    private val audioDir = File(context.filesDir, "mods-history-audio")
    private val legacyDir = File(context.filesDir, "dictate_history")

    suspend fun prepare() = withContext(Dispatchers.IO) {
        migration.withLock {
            val state = context.getSharedPreferences("mods-history", Context.MODE_PRIVATE)
            if (state.getBoolean("imported", false)) return@withLock
            val legacyDb = context.getDatabasePath("dictate_history")
            if (legacyDb.isFile) {
                SQLiteDatabase.openDatabase(legacyDb.path, null, SQLiteDatabase.OPEN_READONLY).use { old ->
                    db.withTransaction {
                        old.rawQuery(
                            "SELECT _id, text, createdAt, pinned, audioPath, failed FROM dictate_history ORDER BY _id",
                            null,
                        ).use { rows ->
                            while (rows.moveToNext()) {
                                val file = rows.getString(4)?.let(::File)?.canonicalFile
                                val audio = file?.takeIf { it.parentFile == legacyDir.canonicalFile && it.isFile }
                                    ?.let { "legacy/${it.name}" }
                                db.entries().add(HistoryEntry(
                                    text = rows.getString(1),
                                    createdAt = rows.getLong(2),
                                    pinned = rows.getInt(3) != 0,
                                    audio = audio,
                                    failed = rows.getInt(5) != 0,
                                    legacyId = rows.getLong(0),
                                ))
                            }
                        }
                    }
                }
            }
            check(state.edit().putBoolean("imported", true).commit())
        }
    }

    fun entries(query: String) = Pager(PagingConfig(pageSize = 35, maxSize = 145)) {
        val terms = SEARCH_WORD.findAll(query.take(256)).map { "\"${it.value}*\"" }.toList()
        if (terms.isEmpty()) db.entries().page() else db.entries().search(terms.joinToString(" "))
    }.flow

    internal suspend fun recentTexts(limit: Int): List<String> {
        prepare()
        return db.entries().recentTexts(limit)
    }

    data class Saved(val id: Long, val audioSaved: Boolean)

    fun runs(actionsOnly: Boolean = false, pasteFailuresOnly: Boolean = false) = Pager(PagingConfig(pageSize = 35, maxSize = 145)) {
        when {
            actionsOnly -> db.runs().actionPage()
            pasteFailuresOnly -> db.runs().pasteFailures()
            else -> db.runs().page()
        }
    }.flow

    suspend fun runForTranscript(id: Long) = db.runs().forTranscript(id)

    suspend fun transcript(id: Long) = db.entries().get(id)

    suspend fun saveRun(entry: DictationRunEntry, screenshot: ByteArray? = null) = db.withTransaction {
        db.runs().add(entry)
        if (screenshot != null && entry.pasteFailed) {
            db.runs().saveScreenshot(PasteFailureScreenshot(entry.id, screenshot))
            db.runs().trimScreenshots()
        }
    }

    suspend fun pasteScreenshot(id: String) = db.runs().screenshot(id)

    suspend fun deleteRun(id: String) = db.runs().delete(id)

    suspend fun save(
        text: String, source: File?, failed: Boolean = false, run: DictationRunEntry? = null, screenshot: ByteArray? = null,
        originalText: String? = null,
    ): Saved = withContext(Dispatchers.IO) {
        val audio = source?.let { retain(it) }
        val id = try {
            db.withTransaction {
                val id = db.entries().add(HistoryEntry(text = text, audio = audio, failed = failed, originalText = originalText))
                if (run != null) saveRun(run.copy(entryId = id), screenshot)
                id
            }
        } catch (failure: Exception) {
            audioFile(audio)?.delete()
            throw failure
        }
        Saved(id, source == null || audio != null)
    }

    private suspend fun retain(source: File): String? {
        val stem = UUID.randomUUID().toString()
        var temporary: File? = null
        return try {
            check(audioDir.isDirectory || audioDir.mkdirs())
            val scratch = File(context.cacheDir, "$stem.m4a")
            temporary = scratch
            val encoded = if (source.extension == "wav" && source.length() <= 12 * 1024 * 1024) {
                AudioEncode.toM4a(source, scratch)
            } else null
            val original = encoded ?: source
            val name = "$stem.${original.extension.ifBlank { "wav" }}"
            val pending = File(audioDir, "$name.partial")
            try {
                original.copyTo(pending)
                check(pending.renameTo(File(audioDir, name)))
            } finally {
                pending.delete()
            }
            "new/$name"
        } catch (_: java.io.IOException) {
            null
        } catch (_: IllegalStateException) {
            null
        } finally {
            temporary?.delete()
        }
    }

    fun audioFile(ref: String?): File? {
        if (ref == null) return null
        val dir = when (ref.substringBefore('/')) {
            "new" -> audioDir
            "legacy" -> legacyDir
            else -> return null
        }
        return File(dir, ref.substringAfter('/')).canonicalFile
            .takeIf { it.parentFile == dir.canonicalFile && it.isFile }
    }

    suspend fun pin(entry: HistoryEntry) = db.entries().pin(entry.id, !entry.pinned)

    suspend fun delete(entry: HistoryEntry) = withContext(Dispatchers.IO) {
        db.entries().delete(entry.id)
        audioFile(entry.audio)?.delete()
    }

    suspend fun storageBytes(): Long = withContext(Dispatchers.IO) {
        listOf(audioDir, legacyDir).sumOf { dir -> dir.listFiles()?.filter { it.isFile }?.sumOf(File::length) ?: 0L }
    }

    suspend fun export(destination: Uri, includeAudio: Boolean) = withContext(Dispatchers.IO) {
        val stream = context.contentResolver.openOutputStream(destination, "wt") ?: error("Cannot write the file")
        ZipOutputStream(stream.buffered()).use { zip ->
            var cursor = 0L
            while (true) {
                val page = db.entries().exportPage(cursor)
                if (page.isEmpty()) break
                page.forEach { entry ->
                    val audio = if (includeAudio) audioFile(entry.audio) else null
                    val exportedName = audio?.let { "audio/${entry.id}.${it.extension}" }
                    zip.putNextEntry(ZipEntry("transcripts/${entry.id}.json"))
                    zip.write(Json.encodeToString(entry.copy(audio = exportedName, legacyId = null)).encodeToByteArray())
                    zip.closeEntry()
                    if (audio != null && exportedName != null) {
                        zip.putNextEntry(ZipEntry(exportedName))
                        audio.inputStream().use { it.copyTo(zip) }
                        zip.closeEntry()
                    }
                    cursor = entry.id
                }
            }
        }
    }

    private companion object {
        val SEARCH_WORD = Regex("[\\p{L}\\p{N}\\p{M}]+")
    }
}
