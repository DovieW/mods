package com.doview.androidmods.obsidian

import android.app.KeyguardManager
import android.os.PowerManager
import android.os.SystemClock
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.*

internal fun timerValue(value: Int, minimum: Int) = if (value <= 0) 0 else value.coerceIn(minimum, 1440)

internal fun SyncOptions.period(reason: String) = if (reason == "Reconcile") fullMinutes else minutes

internal fun checkDue(elapsed: Long, minutes: Int) = minutes > 0 && elapsed >= minutes * 60_000L

internal class VaultPolling(private val client: NativeVaults) {
    private val app get() = client.app
    private val last = ConcurrentHashMap<String, Long>()
    private var ticker: Job? = null

    fun interactive() = app.getSystemService(PowerManager::class.java).isInteractive &&
        !app.getSystemService(KeyguardManager::class.java).isDeviceLocked

    fun checked(item: NativeVault) {
        last[item.id] = SystemClock.elapsedRealtime()
    }

    fun due(item: NativeVault, reason: String): Boolean {
        val active = interactive()
        if (reason == "Active" && !active) return false
        val minutes = if (active && item.options.activeMinutes > 0) item.options.activeMinutes
            else if (reason == "Interval") item.options.minutes else 0
        val previous = last[item.id] ?: return minutes > 0
        // Android may deliver consecutive periodic runs a little early. Only
        // suppress back-to-back jobs while locked, not an entire 15-minute cycle.
        val interval = if (reason == "Interval" && !active && minutes > 0) 1 else minutes
        return checkDue(SystemClock.elapsedRealtime() - previous, interval)
    }

    // A process-local timer cannot wake the device. Let JobScheduler enforce network,
    // battery and cancellation constraints for the actual work, including queued probes.
    @Synchronized fun refresh(enabled: Boolean) {
        val targets = client.vaults.value.filter { enabled && it.automatic && it.time > 0 && it.options.activeMinutes > 0 }
        last.keys.retainAll(client.vaults.value.map { it.id }.toSet())
        if (targets.isEmpty()) {
            ticker?.cancel()
            ticker = null
        } else if (ticker?.isActive != true) {
            ticker = app.appScope.launch(Dispatchers.IO) {
                var wait = 60_000L
                while (isActive) {
                    delay(wait)
                    wait = 60_000L
                    if (!interactive()) continue
                    for (item in client.vaults.value) {
                        ensureActive()
                        if (!item.automatic || item.time <= 0 || item.options.activeMinutes <= 0) continue
                        // Align the next wake-up with the last actual probe, including
                        // JobScheduler latency, so a one-minute setting doesn't become two.
                        val remaining = last[item.id]?.let {
                            it + item.options.activeMinutes * 60_000L - SystemClock.elapsedRealtime()
                        } ?: 0L
                        if (remaining > 0) wait = minOf(wait, remaining)
                        else runCatching { client.queue(item, "Active", 0) }
                            .onFailure { client.notice.value = "Could not schedule a GitHub check." }
                    }
                }
            }
        }
    }
}
