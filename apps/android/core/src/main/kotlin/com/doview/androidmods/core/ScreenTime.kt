package com.doview.androidmods.core

import java.time.LocalDate

const val INSTAGRAM_PACKAGE = "com.instagram.android"

/** One focused application at a time. Clock adjustments cannot add session time. */
class ScreenTime(
    private var day: LocalDate,
    saved: Map<String, Long> = emptyMap(),
) {
    private val totals = saved.toMutableMap()
    private var since = 0L
    var focused: String? = null
        private set

    fun usage(): Map<String, Long> = totals.toMap()

    /** Settle the previous interval before starting another one, including when the screen locks. */
    fun transition(
        next: String?, today: LocalDate, elapsedMs: Long, sinceMidnightMs: Long,
    ): Long {
        val changed = today != day
        if (changed) {
            totals.clear()
            day = today
        }
        focused?.let { app ->
            val duration = (elapsedMs - since).coerceAtLeast(0)
            val used = if (changed) minOf(duration, sinceMidnightMs.coerceAtLeast(0)) else duration
            totals[app] = (totals.getOrDefault(app, 0L) + used).coerceAtMost(86_400_000L)
        }
        focused = next
        since = elapsedMs
        return totals[next] ?: 0L
    }
}
