package com.doview.androidmods.history

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PasteFailureHistoryTest {
    @Test
    fun onlyDetectedAutoSendFailuresAppearInTheFailureFilter() {
        val trace = DictationRunTrace("example.chat") { 0L }
        trace.step("Text inserted")
        trace.step("Auto Send", "App Send button invoked")
        trace.step("Auto Send check", "Could not verify what happened to the draft")
        assertFalse(trace.snapshot().pasteFailed)
        trace.step(AUTO_SEND_FAILED, "The draft stayed in the composer after Send")
        assertTrue(trace.snapshot().pasteFailed)
    }

    @Test
    fun aFailedDockPasteIsStillSearchableAfterSuccessfulDictation() {
        val trace = DictationRunTrace("example.chat") { 0L }
        trace.step("Image paste requested", "Input connection paste; attachment unverified")
        trace.outcome = "Dictated"
        assertFalse(trace.snapshot().pasteFailed)
        trace.step(PASTE_FAILED, "Text history")
        assertTrue(trace.snapshot().pasteFailed)
    }
}
