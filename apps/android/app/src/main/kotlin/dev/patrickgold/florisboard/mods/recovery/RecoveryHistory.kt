package dev.patrickgold.florisboard.mods.recovery

import android.content.Context
import android.util.AtomicFile
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
internal enum class RecoveryTrigger(val title: String) {
    STARTUP("App startup"), BOOT("Device boot"), PERIODIC("Scheduled check"), WIFI("Wi-Fi changed"),
    WATCH("Live check"), SCREEN_ON("Screen turned on"), UNLOCK("Device unlocked"), MANUAL("Manual check"), REMINDER("Reminder follow-up"),
}

@Serializable
internal enum class RecoveryService(val title: String) { SSH("Termux SSH"), SHIZUKU("Shizuku") }

@Serializable
internal enum class RecoveryStatus { UNKNOWN, DOWN, READY, MISSING }

@Serializable
internal enum class RecoveryEvent(val title: String) {
    NO_HEALTH("Health data unavailable"), DOWN("Reported offline"),
    RECOVERED("Recovered"), MISSING("App unavailable"), START_REQUESTED("Start requested"),
    STARTED("Start confirmed"), START_UNCONFIRMED("Start unconfirmed"),
    WAITING_FOR_UNLOCK("Waiting for unlock"), OPEN_REQUESTED("Open app requested"), REMINDER_POSTED("Reminder shown"),
}

@Serializable
internal data class RecoveryEntry(
    val at: Long,
    val service: RecoveryService,
    val trigger: RecoveryTrigger,
    val event: RecoveryEvent,
)

@Serializable
private data class RecoveryJournal(
    val status: Map<RecoveryService, RecoveryStatus> = emptyMap(),
    val entries: List<RecoveryEntry> = emptyList(),
)

internal class RecoveryHistory(context: Context) {
    private val file = AtomicFile(File(context.filesDir, "service-recovery-history.json"))
    private val lock = Mutex()
    private var journal: RecoveryJournal? = null

    suspend fun entries(): List<RecoveryEntry> = withContext(Dispatchers.IO) {
        lock.withLock { load().entries }
    }

    suspend fun observe(trigger: RecoveryTrigger, ssh: RecoveryStatus, shizuku: RecoveryStatus) {
        change { current ->
            val statuses = mapOf(RecoveryService.SSH to ssh, RecoveryService.SHIZUKU to shizuku)
            val new = statuses.mapNotNull { (service, status) ->
                val previous = current.status[service]
                if (previous == status || previous == null && status == RecoveryStatus.READY) return@mapNotNull null
                val event = when (status) {
                    RecoveryStatus.READY -> RecoveryEvent.RECOVERED
                    RecoveryStatus.DOWN -> RecoveryEvent.DOWN
                    RecoveryStatus.UNKNOWN -> RecoveryEvent.NO_HEALTH
                    RecoveryStatus.MISSING -> RecoveryEvent.MISSING
                }
                RecoveryEntry(System.currentTimeMillis(), service, trigger, event)
            }
            RecoveryJournal(statuses, (new + current.entries).take(LIMIT))
        }
    }

    suspend fun record(service: RecoveryService, trigger: RecoveryTrigger, event: RecoveryEvent) {
        change { current ->
            current.copy(entries = (listOf(RecoveryEntry(System.currentTimeMillis(), service, trigger, event)) +
                current.entries).take(LIMIT))
        }
    }

    private fun load(): RecoveryJournal = journal ?: runCatching {
        Json.decodeFromString<RecoveryJournal>(file.readFully().decodeToString())
    }.getOrDefault(RecoveryJournal()).also { journal = it }

    private suspend fun change(update: (RecoveryJournal) -> RecoveryJournal) = withContext(Dispatchers.IO) {
        lock.withLock {
            val current = load()
            val next = update(current)
            if (next == current) return@withLock
            // History failure must never prevent recovery or reminder dismissal.
            try {
                val target = file.startWrite()
                try {
                    target.write(Json.encodeToString(next).encodeToByteArray())
                    file.finishWrite(target)
                } catch (failure: java.io.IOException) {
                    file.failWrite(target)
                }
            } catch (_: java.io.IOException) {
                // Keep the bounded session history when storage is temporarily unavailable.
            }
            journal = next
        }
    }

    private companion object { const val LIMIT = 80 }
}
