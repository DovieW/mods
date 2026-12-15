package dev.patrickgold.florisboard.mods.recovery

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShizukuRetryTest {
    @Test
    fun failedStartsBackOffUntilTheServiceRecovers() {
        val recovery = ShizukuRetry()
        assertTrue(recovery.canTry(0))
        recovery.failed(0)
        assertFalse(recovery.canTry(119_999))
        assertTrue(recovery.canTry(120_000))
        recovery.failed(120_000)
        assertFalse(recovery.canTry(419_999))
        assertTrue(recovery.canTry(420_000))
        recovery.failed(420_000)
        assertFalse(recovery.canTry(1_019_999))
        assertTrue(recovery.canTry(1_020_000))
        recovery.reset()
        assertTrue(recovery.canTry(420_000))
    }

    @Test
    fun automaticStartsGetOneFallbackReminderPerOutage() {
        val recovery = ShizukuRetry()
        assertFalse(recovery.shouldRemind(autoStart = true))
        assertTrue(recovery.shouldRemind(autoStart = false))
        recovery.failed(0)
        assertTrue(recovery.shouldRemind(autoStart = true))
        recovery.reminded()
        recovery.failed(120_000)
        assertFalse(recovery.shouldRemind(autoStart = true))
        recovery.reset()
        assertFalse(recovery.shouldRemind(autoStart = true))
        recovery.failed(420_000)
        assertTrue(recovery.shouldRemind(autoStart = true))
    }
}
