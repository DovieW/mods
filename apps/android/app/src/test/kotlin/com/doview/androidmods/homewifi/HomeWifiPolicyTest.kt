package com.doview.androidmods.homewifi

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeWifiPolicyTest {
    @Test fun onlyTheConfiguredHomeNetworkTriggersAnArrival() {
        val joins = HomeWifiJoin<String>("Home")
        assertFalse(joins.joined("1", "Cafe"))
        assertFalse(joins.joined("1", "Home guest"))
        assertTrue(joins.joined("2", "Home"))
        assertFalse(joins.joined("2", "Home"))
        assertFalse(joins.left("1"))
        assertFalse(joins.joined("2", "Home"))
        assertTrue(joins.left("2"))
        assertTrue(joins.joined("3", "Home"))
    }

    @Test fun overlappingHomeConnectionsAreOneArrival() {
        val joins = HomeWifiJoin<String>("Home")
        assertTrue(joins.joined("1", "Home"))
        assertFalse(joins.joined("2", "Home"))
        assertFalse(joins.left("1"))
        assertTrue(joins.left("2"))
        assertTrue(joins.joined("3", "Home"))
    }

    @Test fun onlyAcceptedOrTransientResponsesHaveTheirExpectedOutcome() {
        assertEquals(HomeHintResult.Accepted, homeHintResult(202))
        for (code in listOf(null, 408, 429, 500, 503)) {
            assertEquals(HomeHintResult.Retry, homeHintResult(code))
        }
        for (code in listOf(200, 301, 400, 401, 403, 404)) {
            assertEquals(HomeHintResult.Rejected, homeHintResult(code))
        }
    }

    @Test fun retriesStopAfterAcknowledgement() = runBlocking {
        val waits = mutableListOf<Long>()
        var calls = 0
        val result = retryHomeHint({ waits.add(it) }, { true }) {
            calls += 1
            if (calls == 2) HomeHintResult.Accepted else HomeHintResult.Retry
        }
        assertEquals(HomeHintResult.Accepted, result)
        assertEquals(listOf(0L, 1_000L), waits)
        assertEquals(2, calls)
    }

    @Test fun disabledOrRevokedBeforeSendingDoesNotMakeARequest() = runBlocking {
        var calls = 0
        val result = retryHomeHint({}, { false }) { calls += 1; HomeHintResult.Accepted }
        assertEquals(null, result)
        assertEquals(0, calls)
    }

    @Test fun disablingDuringRetryCancelsFurtherRequests() = runBlocking {
        var enabled = true
        var calls = 0
        val result = retryHomeHint({ if (it != 0L) enabled = false }, { enabled }) {
            calls += 1
            HomeHintResult.Retry
        }
        assertEquals(null, result)
        assertEquals(1, calls)
    }
}
