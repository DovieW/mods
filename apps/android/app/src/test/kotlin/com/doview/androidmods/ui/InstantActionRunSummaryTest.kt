package com.doview.androidmods.ui

import com.doview.androidmods.history.ActionRunCall
import com.doview.androidmods.history.DictationRunTrace
import com.doview.androidmods.history.FINAL_SPEECH
import com.doview.androidmods.history.FULL_RECORDING
import com.doview.androidmods.history.OPENING_AUDIO
import com.doview.androidmods.history.OPENING_SPEECH
import com.doview.androidmods.history.recordTranscription
import com.doview.androidmods.settings.ProviderConfig
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

class InstantActionRunSummaryTest {
    @Test
    fun fullTranscriptAndLegacyDecisionsDoNotQualifyWithoutOpeningText() {
        val trace = DictationRunTrace("example.editor", instantAction = true) { 0L }.apply {
            step("Opening transcript ready", "18 characters")
            val decision = ActionRunCall(OPENING_AUDIO, "api.openai.com", "routing-model", result = "dictation · 60%")
            finishActionCall(startActionCall("Destination decision", decision), decision)
            speech(FINAL_SPEECH, FULL_RECORDING, "Full transcript only")
            speech(OPENING_SPEECH, "Opening clip", "  ")
        }
        val run = trace.snapshot()
        assertFalse(run.instantAction)
        assertEquals(null, buildActionRunSummary(run.steps()).opening)
        assertEquals("Full transcript only", buildActionRunSummary(run.steps()).finalText)
    }

    @Test
    fun anOpeningClipWithSavedTextQualifiesBeforeRouting() = runBlocking {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }
        val provider = ProviderConfig("https://speech.example/v1", "speech-model", "")
        trace.recordTranscription(OPENING_AUDIO, provider, 3_000) { "Open the notes" }
        val run = trace.snapshot()
        assertTrue(run.instantAction)
        assertEquals("Open the notes", buildActionRunSummary(run.steps()).opening?.text)
    }

    @Test
    fun openingAndDecisionsRemainVisibleWhenFullTranscriptionRetries() = runBlocking {
        var ms = 0L
        val trace = DictationRunTrace("example.editor", instantAction = true) { ms }
        val provider = ProviderConfig("https://speech.example/v1", "speech-model", "")
        trace.recordTranscription(OPENING_AUDIO, provider, 3_000) {
            ms = 320
            "Open the notes"
        }
        trace.speech(OPENING_SPEECH, "Opening file clip", "Open the notes")
        val decision = ActionRunCall(OPENING_AUDIO, "api.openai.com", "routing-model", input = "Open the notes")
        val index = trace.startActionCall("Destination decision", decision)
        assertFailsWith<IOException> {
            trace.recordTranscription(FULL_RECORDING, provider, 4_200) {
                ms = 550
                throw IOException("Transcription failed (HTTP 503)")
            }
        }
        trace.finishActionCall(index, decision.copy(result = "obsidian · 89%"))
        trace.step("Retry requested")
        val full = trace.recordTranscription(FULL_RECORDING, provider, 4_200) {
            ms = 820
            "Open the notes about last week"
        }
        trace.speech(FINAL_SPEECH, FULL_RECORDING, full)
        trace.step("Route selected", "Obsidian · search_notes")
        val run = trace.snapshot()
        assertTrue(run.instantAction)
        val summary = buildActionRunSummary(run.steps())
        assertEquals("Open the notes", summary.opening?.text)
        assertEquals(full, summary.finalText)
        assertEquals(listOf("Transcript ready", "HTTP 503", "Transcript ready"),
            summary.transcriptions.map { it.call?.result })
        assertTrue(summary.transcriptions[1].call?.failed == true)
        assertEquals(listOf("Destination decision", "Route selected"), summary.decisions.map { it.name })
        assertEquals(summary.timeline.sortedBy { it.atMs }, summary.timeline)
        assertEquals("Open the notes", summary.decisions.first().call?.input)
    }
}
