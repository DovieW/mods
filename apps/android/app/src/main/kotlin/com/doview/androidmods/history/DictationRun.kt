package com.doview.androidmods.history

import android.os.SystemClock
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.paging.PagingSource
import com.doview.androidmods.core.InstantAction
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

@Entity(
    indices = [Index(value = ["pasteFailed", "startedAt", "id"]), Index("startedAt"), Index("entryId"), Index(value = ["instantAction", "startedAt", "id"])],
    foreignKeys = [ForeignKey(
        entity = HistoryEntry::class, parentColumns = ["id"], childColumns = ["entryId"],
        onDelete = ForeignKey.CASCADE,
    )],
)
data class DictationRunEntry(
    @PrimaryKey val id: String,
    val startedAt: Long,
    val elapsedMs: Long,
    val outcome: String,
    val appPackage: String?,
    val timeline: String,
    val entryId: Long? = null,
    @ColumnInfo(defaultValue = "0") val instantAction: Boolean = false,
    // This existing indexed column flags failed text delivery, including Auto Send.
    @ColumnInfo(defaultValue = "0") val pasteFailed: Boolean = false,
) {
    fun steps(): List<DictationRunStep> = Json.decodeFromString(timeline)
}

@Entity(foreignKeys = [ForeignKey(entity = DictationRunEntry::class, parentColumns = ["id"], childColumns = ["runId"],
    onDelete = ForeignKey.CASCADE)])
data class PasteFailureScreenshot(@PrimaryKey val runId: String, val jpeg: ByteArray)

internal const val PASTE_FAILED = "Paste failed"
internal const val AUTO_SEND_FAILED = "Auto Send failed"

@Serializable
data class DictationRunStep(
    val atMs: Long, val name: String, val detail: String? = null, val call: ActionRunCall? = null,
    val speech: ActionSpeechSnapshot? = null,
    val actionId: String? = null,
)

@Serializable
data class ActionSpeechSnapshot(val text: String, val source: String)

@Serializable
data class ActionCitation(val url: String, val title: String, val offset: Int)

@Serializable
data class ActionRunCall(
    val stage: String,
    val provider: String,
    val model: String,
    val requestedTier: String? = null,
    val servedTier: String? = null,
    val durationMs: Long? = null,
    val result: String? = null,
    val output: String? = null,
    val inputTokens: Int? = null,
    val outputTokens: Int? = null,
    val failed: Boolean = false,
    val input: String? = null,
    val audioMs: Long? = null,
    val screenContext: Boolean = false,
    val interpretedQuestion: String? = null,
    val citations: List<ActionCitation> = emptyList(),
    val requestBody: JsonObject? = null,
)

internal class DictationRunTrace(
    private val appPackage: String?,
    val instantAction: Boolean = false,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
) {
    private val id = UUID.randomUUID().toString()
    private val startedAt = System.currentTimeMillis()
    private val startedElapsed = clock()
    private val events = mutableListOf<DictationRunStep>()
    private var requestCharacters = 0
    var outcome = "Closed"
    var failureScreenshot: ByteArray? = null

    @Synchronized
    fun step(name: String, detail: String? = null) {
        events += DictationRunStep(clock() - startedElapsed, name, detail)
    }

    @Synchronized
    fun actionDispatched(action: InstantAction, result: String) {
        events += DictationRunStep(clock() - startedElapsed, ACTION_DISPATCHED, result, actionId = action.id)
    }

    @Synchronized
    fun speech(name: String, source: String, text: String) {
        if (instantAction && text.isNotBlank()) {
            events += DictationRunStep(clock() - startedElapsed, name, speech = ActionSpeechSnapshot(text.take(12_000), source))
        }
    }

    @Synchronized
    fun startActionCall(name: String, call: ActionRunCall): Int {
        val index = events.size
        val length = call.requestBody?.toString()?.length ?: 0
        val saved = if (requestCharacters + length <= 160_000) {
            requestCharacters += length
            call
        } else call.copy(requestBody = null)
        events += DictationRunStep(clock() - startedElapsed, name, call = saved)
        return index
    }

    @Synchronized
    fun finishActionCall(index: Int, call: ActionRunCall) {
        val step = events[index]
        events[index] = step.copy(call = call.copy(durationMs = clock() - startedElapsed - step.atMs,
            requestBody = step.call?.requestBody))
    }

    @Synchronized
    fun snapshot() = DictationRunEntry(
        id, startedAt, clock() - startedElapsed, outcome, appPackage,
        Json.encodeToString(events), instantAction = instantAction &&
            (events.savedOpeningSpeech() != null || events.any { it.name == ACTION_PHRASE }),
        pasteFailed = outcome == "Insertion unavailable" || events.any { it.name == PASTE_FAILED || it.name == AUTO_SEND_FAILED },
    )
}

@Dao
interface DictationRunsDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun add(entry: DictationRunEntry)

    @Query("SELECT * FROM DictationRunEntry ORDER BY startedAt DESC, id DESC")
    fun page(): PagingSource<Int, DictationRunEntry>

    @Query("SELECT * FROM DictationRunEntry WHERE instantAction = 1 ORDER BY startedAt DESC, id DESC")
    fun actionPage(): PagingSource<Int, DictationRunEntry>

    @Query("SELECT * FROM DictationRunEntry WHERE entryId = :transcript LIMIT 1")
    suspend fun forTranscript(transcript: Long): DictationRunEntry?

    @Query("SELECT * FROM DictationRunEntry WHERE pasteFailed = 1 ORDER BY startedAt DESC, id DESC")
    fun pasteFailures(): PagingSource<Int, DictationRunEntry>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun saveScreenshot(image: PasteFailureScreenshot)

    @Query("SELECT jpeg FROM PasteFailureScreenshot WHERE runId = :id")
    suspend fun screenshot(id: String): ByteArray?

    @Query("""DELETE FROM PasteFailureScreenshot WHERE runId IN (
        SELECT s.runId FROM PasteFailureScreenshot s JOIN DictationRunEntry r ON r.id = s.runId
        ORDER BY r.startedAt DESC, r.id DESC LIMIT -1 OFFSET 12)""")
    suspend fun trimScreenshots()

    @Query("DELETE FROM DictationRunEntry WHERE id = :id")
    suspend fun delete(id: String)
}
