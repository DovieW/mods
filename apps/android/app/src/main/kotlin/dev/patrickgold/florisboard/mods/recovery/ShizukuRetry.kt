package dev.patrickgold.florisboard.mods.recovery

internal class ShizukuRetry {
    private var failures = 0
    private var retryAt = 0L
    private var reminderPosted = false

    fun canTry(now: Long): Boolean = now >= retryAt

    fun failed(now: Long) {
        val backoff = BACKOFF_MS[failures]
        failures = (failures + 1).coerceAtMost(BACKOFF_MS.lastIndex)
        retryAt = now + backoff
    }

    fun shouldRemind(autoStart: Boolean) = !reminderPosted && (!autoStart || failures > 0)

    fun reminded() {
        reminderPosted = true
    }

    fun reset() {
        failures = 0
        retryAt = 0L
        reminderPosted = false
    }

    private companion object {
        val BACKOFF_MS = longArrayOf(120_000L, 300_000L, 600_000L)
    }
}
