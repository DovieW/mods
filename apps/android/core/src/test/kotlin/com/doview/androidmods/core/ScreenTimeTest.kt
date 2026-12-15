package com.doview.androidmods.core

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ScreenTimeTest {
    private val today = LocalDate.of(2026, 12, 14)
    private val app = INSTAGRAM_PACKAGE

    @Test fun upgradeAndSettingsRoundTrip() {
        val defaults = ModsConfig.decode("{}")
        assertFalse(defaults.enabled(ModId.SCREEN_TIME))
        assertEquals(mapOf(app to 20), defaults.screenTimeMinutes)
        val edited = defaults.setEnabled(ModId.SCREEN_TIME, true)
            .copy(screenTimeMinutes = mapOf(app to 12, "example.app" to 45))
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(ModsConfig.serializer(), edited))
        assertTrue(restored.screenTimeEnabled)
        assertEquals(edited.screenTimeMinutes, restored.screenTimeMinutes)
        assertEquals(emptyMap(), defaults.copy(screenTimeMinutes = emptyMap()).checked().screenTimeMinutes)
        for (invalid in listOf(-1, 0, 1441)) {
            assertFailsWith<IllegalArgumentException> {
                defaults.copy(screenTimeMinutes = mapOf(app to invalid)).checked()
            }
        }
    }

    @Test fun separateBudgetsAcrossVisitsLocksAndRestarts() {
        val timer = ScreenTime(today)
        fun focus(pkg: String?, minutes: Long) = timer.transition(pkg, today, minutes * 60_000, 0)
        assertEquals(0L, focus(app, 1))
        assertEquals(5 * 60_000L, focus(app, 6))
        focus(null, 11)
        focus("example.app", 21)
        assertEquals(10 * 60_000L, focus(app, 24))
        assertEquals(20 * 60_000L, focus(app, 34))
        focus(null, 34)
        assertEquals(20 * 60_000L, focus(app, 38))
        assertEquals(3 * 60_000L, timer.usage()["example.app"])
        val restarted = ScreenTime(today, timer.usage())
        assertEquals(20 * 60_000L, restarted.transition(app, today, 42, 0))
    }

    @Test fun midnightSplitsActiveSessionAndDropsOldTotals() {
        val timer = ScreenTime(today, mapOf(app to 2000L, "example.app" to 1000L))
        timer.transition(app, today, 10, 0)
        assertEquals(25L, timer.transition(app, today.plusDays(1), 100, 25))
        assertEquals(mapOf(app to 25L), timer.usage())
        timer.transition(null, today.plusDays(1), 200, 125)
        assertEquals(0L, timer.transition(app, today.plusDays(2), 300, 100))
    }
}
