package com.doview.androidmods.obsidian

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONArray
import org.json.JSONObject

internal data class SyncOptions(
    val open: Boolean = true, val leave: Boolean = true, val capture: Boolean = true,
    val boot: Boolean = false, val wifi: Boolean = false, val battery: Boolean = true,
    val alerts: Boolean = true, val minutes: Int = 15, val delay: Int = 5,
    val activeMinutes: Int = 5, val fullMinutes: Int = 60, val reviewDeletions: Boolean = false,
) {
    fun write(json: JSONObject) {
        json.put("reviewDeletions", reviewDeletions)
        json.put("activeMinutes", activeMinutes).put("fullMinutes", fullMinutes)
        json.put("open", open).put("leave", leave).put("capture", capture).put("boot", boot)
            .put("wifi", wifi).put("battery", battery).put("alerts", alerts).put("minutes", minutes).put("delay", delay)
    }
    companion object {
        fun read(json: JSONObject): SyncOptions {
            val interval = json.optInt("minutes", 15)
            // A previously disabled schedule must stay disabled. Respect slower custom cadences.
            val standard = interval == 15
            return SyncOptions(json.optBoolean("open"), json.optBoolean("leave"),
            json.optBoolean("capture"), json.optBoolean("boot"), json.optBoolean("wifi"),
            json.optBoolean("battery"), json.optBoolean("alerts", true), timerValue(interval, 15),
            json.optInt("delay", 5).coerceIn(0, 3600),
            timerValue(json.optInt("activeMinutes", if (standard) 5 else 0), 1),
            timerValue(json.optInt("fullMinutes", if (standard) 60 else interval), 15),
            reviewDeletions = json.optBoolean("reviewDeletions", false))
        }
    }
}

internal fun Exception.explanation(): String {
    val ssh = generateSequence<Throwable>(this) { it.cause }.take(12)
        .filterIsInstance<com.jcraft.jsch.JSchException>().firstOrNull()?.message
    return when {
        this is VaultProblem -> detail
        this is SecurityException -> "Reconnect this folder with write access in Obsidian settings."
        ssh?.contains("Auth fail") == true -> "GitHub did not accept this key. Check SSH settings."
        ssh?.contains("hostkey", true) == true || ssh?.contains("host key", true) == true ->
            "GitHub host verification failed. Check for an Android Mods update."
        ssh != null || this is org.eclipse.jgit.errors.TransportException ->
            "Check the repository, key access and connection. GitHub SSH needs port 22."
        else -> "Check storage space, folder access and the GitHub repository."
    }
}

internal data class SyncEvent(val time: Long, val reason: String, val message: String, val ok: Boolean, val elapsedMs: Long = -1)

internal class SyncJournal(context: Context) {
    private val prefs = context.getSharedPreferences("vault-events", Context.MODE_PRIVATE)
    val revision = MutableStateFlow(0)
    fun events(item: NativeVault): List<SyncEvent> {
        val rows = JSONArray(prefs.getString(item.id, "[]"))
        return (rows.length()-1 downTo 0).map {
            val row = rows.getJSONArray(it)
            SyncEvent(row.getLong(0), row.getString(1), row.getString(2), row.getBoolean(3), row.optLong(4, -1))
        }
    }
    fun record(item: NativeVault, reason: String, message: String, ok: Boolean, elapsedMs: Long) {
        val rows = JSONArray(prefs.getString(item.id, "[]"))
        rows.put(JSONArray().put(System.currentTimeMillis()).put(reason).put(message.take(800)).put(ok).put(elapsedMs))
        while (rows.length() > 500) rows.remove(0)
        prefs.edit().putString(item.id, rows.toString()).apply()
        revision.value++
    }
    fun remove(item: NativeVault) {
        prefs.edit().remove(item.id).apply()
        revision.value++
    }
    fun diagnostics(item: NativeVault) = events(item).joinToString("\n") {
        "${it.time} ${it.reason} " + (if (it.ok) "OK" else "Failed") + it.durationLabel()
    }
}

internal fun SyncEvent.durationLabel() = if (elapsedMs < 0) "" else " · $elapsedMs ms"
