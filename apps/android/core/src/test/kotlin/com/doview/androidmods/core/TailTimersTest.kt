package com.doview.androidmods.core

import kotlin.test.*
import kotlinx.serialization.json.Json

class TailTimersTest {
    private val on = TailSettings(true, true)
    private val start = TailTimers().advance(on, VpnState.DOWN, true, 1000).timers
    private fun TailTimers.tick(time: Long, action: TailAction = TailAction.CHECK, minutes: Int = 0,
        token: Long = 0, vpn: VpnState = VpnState.DOWN, internet: Boolean = true) =
        advance(on, vpn, internet, time, TailCommand(action, minutes, token, lan = true))

    @Test fun disconnectedDeadlineSurvivesRestartAndOnlyFiresOnce() {
        assertEquals(3601000L, start.reconnectAt)
        val restored = Json.decodeFromString<TailTimers>(Json.encodeToString(TailTimers.serializer(), start))
        assertEquals(start, restored.tick(3600999).timers)
        val due = restored.tick(3601000)
        assertTrue(due.connect)
        assertFalse(due.timers.tick(9000000).connect)
        assertTrue(due.timers.tick(9000001, TailAction.CONNECT).connect)
    }

    @Test fun deferRejectsStaleNotificationAndPausePersistsUntilManualReconnect() {
        val later = start.tick(2000, TailAction.DEFER, 1440, start.revision).timers
        assertEquals(86402000L, later.reconnectAt)
        assertEquals(later, later.tick(3000, TailAction.CONNECT, token = start.revision).timers)
        val paused = later.tick(4000, TailAction.PAUSE, token = later.revision).timers
        assertTrue(paused.paused)
        assertEquals(paused, paused.tick(90000000).timers)
        val up = paused.tick(90000001, vpn = VpnState.CONNECTED).timers
        assertFalse(up.paused)
        assertEquals(93600002L, up.tick(90000002).timers.reconnectAt)
    }

    @Test fun blockOfflineOtherVpnAndMissingClient() {
        assertFalse(start.tick(4000000, internet = false).connect)
        for (state in VpnState.entries - VpnState.DOWN)
            assertFalse(start.tick(4000000, vpn = state).connect)
        assertEquals(0L, start.tick(2000, vpn = VpnState.CONNECTED).timers.reconnectAt)
        assertEquals(TailTimers(), start.advance(TailSettings(), VpnState.DOWN, true, 4000000).timers)
    }

    @Test fun exitIsIndependentCancellableAndExplicitAboutLan() {
        val armed = start.tick(3000, TailAction.ARM, 5).timers
        val extended = armed.tick(4000, TailAction.EXTEND, 30, armed.exitRevision).timers
        assertEquals(2103000L, extended.exitAt)
        assertEquals(extended, extended.tick(5000, TailAction.CANCEL, token = armed.exitRevision).timers)
        val cancelled = extended.tick(6000, TailAction.CANCEL).timers
        assertFalse(cancelled.tick(2103000).clear)
        val result = extended.advance(on.copy(reconnect = false), VpnState.CONNECTED, true, 2103000)
        assertTrue(result.clear && result.timers.lan && !result.connect)
        assertFalse(result.timers.tick(2200000).clear)
        assertEquals(0L, armed.advance(TailSettings(), VpnState.CONNECTED, true, 3000000).timers.exitAt)
    }
}
