package com.doview.androidmods.core

import com.doview.androidmods.core.remotesend.*
import com.doview.androidmods.core.remotesend.HomeRoute.*
import kotlin.test.*

class HomeRoutingTest {
    private fun pc(age: Long, mode: Int = 3) = ActivitySample("desktop", age, mode)
    private fun laptop(age: Long, mode: Int = 2) = ActivitySample("laptop", age, mode, "work")

    @Test fun finishAutomaticallyFollowsInput() {
        assertEquals(Desktop("laptop", false), homeRoute(listOf(pc(8000), laptop(100))))
        assertEquals(Desktop("desktop", true), homeRoute(listOf(pc(10), laptop(500))))
        assertEquals(Hold, homeRoute(listOf(pc(100), laptop(120))))
        assertEquals(Hold, homeRoute(listOf(pc(100, 1), laptop(990))))
        assertEquals(Hold, homeRoute(listOf(pc(100), null)))
    }
    @Test fun phoneSearchRequiresConfirmedInactivity() {
        assertEquals(Search, homeRoute(listOf(pc(990000, 0), laptop(610000, 0))))
        assertEquals(Search, homeRoute(listOf(pc(600000))))
        assertEquals(Desktop("desktop", true), homeRoute(listOf(pc(599999))))
        assertEquals(Hold, homeRoute(listOf(pc(600050).copy(endMs = 90))))
        assertEquals(Hold, homeRoute(listOf(pc(800000)), allowSearch = false))
        assertEquals(Hold, homeRoute(listOf(null)))
    }
    @Test fun remminaNeedsBothForegroundAndBoundRdp() {
        val client = laptop(100, 4)
        val work = ActivitySample("work", 110, 11)
        assertEquals(Desktop("work", true, "laptop"), homeRoute(listOf(client, work, pc(900))))
        assertEquals(Hold, homeRoute(listOf(client, pc(900))))
        assertEquals(Hold, homeRoute(listOf(client, work.copy(mode = 3))))
        assertEquals(Hold, homeRoute(listOf(client.copy(work = null), work)))
        assertEquals(Hold, homeRoute(listOf(laptop(800), work)))
    }
    @Test fun receiverSnapshotVector() {
        val crypto = TransferCrypto(ByteArray(32), "ee728770-9057-4ff2-b4d5-d67763a456ea")
        assertEquals(599999L to 11, crypto.focus("AAAAAAAAAAAAAAAACMCrejw7PTCa5ivTHdSvbyR0IcM"))
        assertFails { TransferCrypto(ByteArray(32) { 1 }, "ee728770-9057-4ff2-b4d5-d67763a456ea").focus("AAAAAAAAAAAAAAAACMCrejw7PTCa5ivTHdSvbyR0IcM") }
    }

    @Test fun lostAcknowledgementCannotReplay() {
        val attempt = HomeAttempt()
        assertTrue(attempt.canRetry(false))
        attempt.commit()
        assertFails { attempt.commit() }
        assertFalse(attempt.canRetry(false))
        assertTrue(attempt.canRetry(true))
    }
}

class PhoneRdpTest {
    @Test fun onlyVisibleSessionControls() {
        assertFalse(phoneRdpSurface(WINDOWS_APP, emptySet()))
        assertFalse(phoneRdpSurface("other", setOf("renderView")))
        assertTrue(phoneRdpSurface(WINDOWS_APP, setOf("renderView")))
        assertTrue(phoneRdpSurface(WINDOWS_APP, setOf("bbar_keyboard")))
        for (overlay in listOf("connectDialog", "connect_cancel_button", "sessionSwitcherLayout", "disconnect_all_btn"))
            assertFalse(phoneRdpSurface(WINDOWS_APP, setOf("renderView", overlay)))
    }

    @Test fun directPhoneSessionDoesNotElectLocalOrRemminaTargets() {
        val sample = ActivitySample("work", 100, 11)
        assertEquals(Desktop("work", true), phoneRdpRoute(listOf(sample)))
        assertEquals(Desktop("work", false), phoneRdpRoute(listOf(sample.copy(mode = 10))))
        for (mode in listOf(0, 1, 2, 3, 4, 5, 9, 12))
            assertEquals(Hold, phoneRdpRoute(listOf(sample.copy(mode = mode))))
        assertEquals(Hold, phoneRdpRoute(emptyList()))
        assertEquals(Hold, phoneRdpRoute(listOf(sample, sample.copy(device = "another"))))
        assertEquals(Hold, phoneRdpRoute(listOf(sample.copy(ageMs = 600000))))
        assertEquals(Hold, homeRoute(listOf(sample)))
    }
}

class RdpFallbackTest {
    @Test fun requiresLiveSessionAndKnownNonDelivery() {
        for (offline in listOf(false, true)) {
            assertEquals(RdpFallback.NONE, rdpFallback(false, true, offline))
            assertEquals(RdpFallback.NONE, rdpFallback(true, false, offline))
        }
        assertEquals(RdpFallback.AUTOMATIC, rdpFallback(true, true, true))
        assertEquals(RdpFallback.ASK, rdpFallback(true, true, false))
    }
}

class RdpDestinationTest {
    @Test fun unpairedIsAlwaysKeyboard() {
        val choice = RdpDestination(false)
        assertFalse(choice.canSwitch)
        choice.switch()
        assertTrue(choice.keyboard)
    }

    @Test fun switchOnlyWhileRecordingAndResetForNextTake() {
        val choice = RdpDestination(true)
        assertFalse(choice.keyboard)
        choice.switch()
        assertTrue(choice.keyboard)
        choice.switch()
        assertFalse(choice.keyboard)
        choice.switch()
        choice.lock()
        assertFalse(choice.canSwitch)
        choice.switch()
        assertTrue(choice.keyboard)
        assertFalse(RdpDestination(true).keyboard)
    }
}
