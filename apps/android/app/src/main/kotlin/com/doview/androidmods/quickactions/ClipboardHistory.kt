package com.doview.androidmods.quickactions

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.content.ContentResolver
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.AtomicFile
import androidx.core.content.FileProvider
import com.doview.androidmods.core.ClipboardRetention
import com.doview.androidmods.mods
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
internal data class ClipboardItem(
    val id: String,
    val text: String? = null,
    val mime: String? = null,
    val pinned: Boolean = false,
    val copiedAt: Long = 0,
    val sourceApp: String? = null,
    val credential: Boolean = false,
) {
    val preview: String get() = text?.lineSequence()?.firstOrNull { it.isNotBlank() }?.take(160) ?: "Image"
}

internal class ClipboardHistory(private val context: Context) {
    private val folder = File(context.filesDir, "mods-clipboard")
    private val images = File(folder, "images")
    private val index = AtomicFile(File(folder, "history.json"))
    private val mutex = Mutex()
    private val database = object : SQLiteOpenHelper(context, "clipboard-history.db", null, 1) {
        override fun onConfigure(db: SQLiteDatabase) {
            db.rawQuery("PRAGMA secure_delete=ON", null).use { it.moveToFirst() }
        }

        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL("CREATE TABLE clips (id TEXT PRIMARY KEY, body TEXT, mime TEXT, pinned INTEGER NOT NULL, copied INTEGER NOT NULL, app TEXT, credential INTEGER NOT NULL, expires INTEGER)")
            db.execSQL("CREATE INDEX clipboard_expiry ON clips(expires)")
            db.execSQL("CREATE INDEX clipboard_order ON clips(pinned DESC, copied DESC)")
            db.execSQL("CREATE TABLE expired_clips (copied INTEGER PRIMARY KEY)")
        }
        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
    }
    private var migrated = false
    private var applied: ClipboardRetention? = null
    private var scheduledDeadline: Long? = null
    internal val revisions = kotlinx.coroutines.flow.MutableStateFlow(0L)

    private fun write(db: SQLiteDatabase, item: ClipboardItem, policy: ClipboardRetention) {
        val data = ContentValues().apply {
            put("id", item.id)
            put("body", item.text)
            put("mime", item.mime)
            put("pinned", if (item.pinned) 1 else 0)
            put("copied", item.copiedAt)
            put("app", item.sourceApp)
            put("credential", if (item.credential) 1 else 0)
            put("expires", policy.deadline(item.copiedAt, item.sourceApp, item.credential))
        }
        check(db.insertWithOnConflict("clips", null, data, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
    }

    private fun open(policy: ClipboardRetention, schedule: Boolean = true): SQLiteDatabase {
        val db = database.writableDatabase
        if (!migrated) {
            if (index.baseFile.exists()) {
                val legacy = Json.decodeFromString<List<ClipboardItem>>(index.readFully().decodeToString())
                val now = System.currentTimeMillis()
                db.beginTransaction()
                try {
                    if (android.database.DatabaseUtils.queryNumEntries(db, "clips") == 0L) {
                        legacy.forEachIndexed { position, item ->
                            write(db, item.copy(copiedAt = now - position, credential = isCredential(item.text)), policy)
                        }
                    }
                    db.setTransactionSuccessful()
                } finally { db.endTransaction() }
                index.delete()
            }
            migrated = true
        }
        if (applied != policy) {
            db.beginTransaction()
            try {
                db.rawQuery("SELECT id,copied,app,credential FROM clips", null).use {
                    while (it.moveToNext()) {
                        val deadline = policy.deadline(it.getLong(1), it.getString(2), it.getInt(3) != 0)
                        db.update("clips", ContentValues().apply { put("expires", deadline) }, "id=?", arrayOf(it.getString(0)))
                    }
                }
                db.setTransactionSuccessful()
            } finally { db.endTransaction() }
            applied = policy
        }
        purge(db, schedule)
        return db
    }

    private fun purge(db: SQLiteDatabase, schedule: Boolean = true) {
        val now = System.currentTimeMillis()
        val expired = arrayOf(now.toString())
        val files = db.rawQuery("SELECT id FROM clips WHERE mime IS NOT NULL AND expires<=?", expired).use {
            buildList { while (it.moveToNext()) add(it.getString(0)) }
        }
        db.execSQL("INSERT OR IGNORE INTO expired_clips SELECT copied FROM clips WHERE expires<=?", arrayOf(now))
        if (db.delete("clips", "expires<=?", expired) > 0) revisions.value++
        if (!schedule) scheduledDeadline = null
        files.forEach { imageFile(it).delete() }
        if (!schedule) return
        val next = db.rawQuery("SELECT MIN(expires) FROM clips", null).use {
            if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null
        }
        if (next == scheduledDeadline) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (next == null) {
            scheduler.cancel(CLIPBOARD_EXPIRY_JOB)
            scheduledDeadline = null
        } else if (scheduler.schedule(JobInfo.Builder(CLIPBOARD_EXPIRY_JOB, ComponentName(context, ClipboardExpiryJob::class.java))
                .setMinimumLatency((next - now).coerceAtLeast(0)).setPersisted(true).build()) == JobScheduler.RESULT_SUCCESS) {
            scheduledDeadline = next
        }
    }

    private fun policy() = context.mods.config.value?.clipboardRetention ?: ClipboardRetention()

    suspend fun sweep(policy: ClipboardRetention, schedule: Boolean = true) =
        withContext(Dispatchers.IO) { mutex.withLock { open(policy, schedule); Unit } }

    suspend fun available(item: ClipboardItem): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            open(policy()).rawQuery("SELECT 1 FROM clips WHERE id=? AND copied=?",
                arrayOf(item.id, item.copiedAt.toString())).use { it.moveToFirst() }
        }
    }

    suspend fun items(query: String = "", imagesOnly: Boolean = false, limit: Int = 100, offset: Int = 0): List<ClipboardItem> =
        withContext(Dispatchers.IO) { mutex.withLock {
            val db = open(policy())
            val selection = buildList {
                if (imagesOnly) add("mime IS NOT NULL")
                if (query.isNotBlank()) add("instr(lower(coalesce(body, 'image')), lower(?)) > 0")
            }.joinToString(" AND ").ifEmpty { null }
            val args = if (query.isBlank()) null else arrayOf(query.trim())
            db.query("clips", null, selection, args, null, null, "pinned DESC,copied DESC,id",
                "${offset.coerceAtLeast(0)},${limit.coerceIn(1, 250)}").use {
                buildList { while (it.moveToNext()) add(ClipboardItem(it.getString(0), it.getString(1),
                    it.getString(2), it.getInt(3) != 0, it.getLong(4), it.getString(5), it.getInt(6) != 0)) }
            }
        } }

    suspend fun capture(clip: ClipData, app: String? = null) = withContext(Dispatchers.IO) {
        if (clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true ||
            clip.itemCount !in 1..16) return@withContext
        mutex.withLock {
            val retention = policy()
            val db = open(retention)
            val copiedAt = clip.description.timestamp
            val now = System.currentTimeMillis()
            if (copiedAt > 0) {
                if (db.rawQuery("SELECT 1 FROM expired_clips WHERE copied=?", arrayOf(copiedAt.toString())).use { it.moveToFirst() }) {
                    return@withLock
                }
                db.delete("expired_clips", "copied<?", arrayOf(copiedAt.toString()))
            }
            // Clipboard-wide MIME types are hints. Some apps advertise only text/uri-list.
            val offeredImage = (0 until clip.description.mimeTypeCount).map(clip.description::getMimeType)
                .firstOrNull { it.startsWith("image/") && it != "image/*" }
            val items = (0 until clip.itemCount).map(clip::getItemAt)
            val credential = items.any { isCredential(it.text?.toString()) }
            val captureContext = db.rawQuery("SELECT app FROM clips WHERE copied=? LIMIT 1", arrayOf(copiedAt.toString())).use {
                if (it.moveToFirst()) it.getString(0) else app
            }
            val cutoff = retention.deadline(copiedAt, captureContext, credential)
            if (cutoff != null && (copiedAt < 1 || cutoff <= now)) {
                if (copiedAt > 0) db.execSQL("INSERT OR IGNORE INTO expired_clips VALUES(?)", arrayOf(copiedAt))
                return@withLock
            }
            for (item in items) {
                val text = item.text?.toString()?.takeIf { it.isNotBlank() && it.length <= 32_000 }
                val image = item.uri?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT }?.let {
                    saveImage(it, offeredImage.takeIf { items.size == 1 })
                }
                val incoming = image ?: text?.let { ClipboardItem(hash(it.encodeToByteArray()), text = it) } ?: continue
                val saved = db.rawQuery("SELECT pinned,copied,app,credential FROM clips WHERE id=?", arrayOf(incoming.id)).use {
                    val existing = it.moveToFirst()
                    val pinned = existing && it.getInt(0) != 0
                    if (existing && it.getLong(1) == copiedAt) {
                        incoming.copy(pinned = pinned, copiedAt = copiedAt,
                            sourceApp = it.getString(2), credential = it.getInt(3) != 0 || credential)
                    } else incoming.copy(pinned = pinned, copiedAt = copiedAt.takeIf { it > 0 } ?: now,
                        sourceApp = captureContext, credential = credential)
                }
                write(db, saved, retention)
            }
            purge(db)
        }
    }

    suspend fun togglePin(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock { open(policy()).execSQL("UPDATE clips SET pinned=1-pinned WHERE id=?", arrayOf(id)) }
    }

    suspend fun delete(id: String? = null) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val db = open(policy())
            db.delete("clips", if (id == null) null else "id=?", id?.let { arrayOf(it) })
            if (id == null) images.listFiles()?.forEach(File::delete) else imageFile(id).delete()
            purge(db)
        }
    }

    private fun isCredential(text: String?): Boolean = text != null && credentialPattern.containsMatchIn(text)

    private companion object {
        val credentialPattern = Regex(
            """-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[\w-]{20,}|github_pat_[\w_]{20,}|gh[pousr]_[\w]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{20,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b"""
        )
    }

    private fun imageFile(id: String) = File(images, "$id.image")

    fun imageFile(item: ClipboardItem): File? =
        item.id.takeIf { item.mime != null && it.matches(Regex("[a-f0-9]{64}")) }?.let(::imageFile)

    fun clip(item: ClipboardItem): ClipData? {
        item.text?.let { return ClipData.newPlainText("Saved text", it) }
        val file = imageFile(item)?.takeIf(File::isFile) ?: return null
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.media_file_provider", file)
        return ClipData("Saved image", arrayOf(requireNotNull(item.mime)), ClipData.Item(uri))
    }

    private suspend fun saveImage(uri: Uri, offeredImage: String?): ClipboardItem? {
        val resolver = context.contentResolver
        val declared = try { resolver.getType(uri) } catch (_: RuntimeException) { null }
        if (declared != null && declared !in setOf("application/octet-stream", "text/uri-list", "*/*") &&
            !declared.startsWith("image/") && offeredImage == null) return null
        check(images.isDirectory || images.mkdirs())
        val temporary = File.createTempFile("clip-", ".tmp", images)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            val bytes = resolver.openInputStream(uri)?.use { input ->
                temporary.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    var total = 0
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > 32 * 1024 * 1024) return null
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                    }
                    total
                }
            } ?: return null
            if (bytes == 0) return null
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(temporary.path, bounds)
            val mime = bounds.outMimeType ?: return null
            if (!mime.startsWith("image/")) return null
            val id = digest.digest().toHex()
            val destination = imageFile(id)
            if (!destination.isFile && !temporary.renameTo(destination)) return null
            return ClipboardItem(id, mime = mime)
        } catch (_: IOException) {
            return null
        } catch (_: SecurityException) {
            return null
        } finally {
            temporary.delete()
        }
    }

    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
}

private const val CLIPBOARD_EXPIRY_JOB = 9176021

internal class ClipboardExpiryJob : JobService() {
    private var work: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        work = mods.appScope.launch {
            val config = mods.config.filterNotNull().first()
            try {
                mods.clipboardHistory.sweep(config.clipboardRetention, schedule = false)
            } catch (failure: kotlinx.coroutines.CancellationException) {
                throw failure
            } catch (_: Exception) {
                jobFinished(params, true)
                return@launch
            }
            jobFinished(params, false)
            try { mods.clipboardHistory.sweep(config.clipboardRetention) }
            catch (failure: kotlinx.coroutines.CancellationException) { throw failure }
            catch (_: Exception) { android.util.Log.w("ClipboardHistory", "Could not schedule clipboard expiry") }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        work?.cancel()
        return true
    }
}
