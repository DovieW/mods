package com.doview.androidmods.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SpeakerGuardTest {
    @Test
    fun onlyConfirmedHeadphoneToSpeakerFallbackBlocksMedia() {
        val guard = SpeakerGuard()
        assertFalse(guard.update(MediaOutput.SPEAKER, 1)!!)
        assertFalse(guard.update(MediaOutput.HEADPHONES, 2)!!)
        assertEquals(null, guard.update(MediaOutput.UNKNOWN, 3))
        assertTrue(guard.update(MediaOutput.SPEAKER, 4)!!)
        assertFalse(guard.update(MediaOutput.OTHER, 5)!!)
        assertFalse(guard.update(MediaOutput.SPEAKER, 6)!!)
    }

    @Test
    fun overrideExpiresAndReconnectionReleasesFallback() {
        val guard = SpeakerGuard()
        assertFalse(guard.update(MediaOutput.HEADPHONES, 1)!!)
        guard.useSpeakerUntil(10)
        assertFalse(guard.update(MediaOutput.SPEAKER, 9)!!)
        assertTrue(guard.update(MediaOutput.SPEAKER, 10)!!)
        assertFalse(guard.update(MediaOutput.HEADPHONES, 11)!!)
        assertTrue(guard.update(MediaOutput.SPEAKER, 12)!!)
        guard.releaseCurrentFallback()
        assertFalse(guard.update(MediaOutput.SPEAKER, 13)!!)
    }
}
