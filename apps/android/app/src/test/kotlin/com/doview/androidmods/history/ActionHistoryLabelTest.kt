package com.doview.androidmods.history

import com.doview.androidmods.core.InstantAction
import kotlin.test.Test
import kotlin.test.assertEquals

class ActionHistoryLabelTest {
    @Test
    fun dispatchedOperationTakesPrecedenceOverTheEarlierGuess() {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }.apply {
            step("Action selected", InstantAction.OPEN_APP.id)
            actionDispatched(InstantAction.SETTINGS, "Opened Wi-Fi")
            outcome = "Opened Wi-Fi"
        }
        assertEquals("Open settings", trace.snapshot().actionHistoryLabel())
    }

    @Test
    fun existingDispatchesUseTheirRecordedOperation() {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }.apply {
            step("Exact device command", "open_app · Chrome")
            step(ACTION_DISPATCHED, "Opened Chrome")
            outcome = "Opened Chrome"
        }
        assertEquals("Open app", trace.snapshot().actionHistoryLabel())
    }

    @Test
    fun removedActionsKeepTheirHistoryLabels() {
        for ((id, title) in mapOf("open_todoist" to "Open Todoist", "chatgpt_search" to "ChatGPT Search")) {
            val trace = DictationRunTrace(null, instantAction = true) { 0L }.apply {
                step("Action selected", id)
                step(ACTION_DISPATCHED, "Opened $title")
            }
            assertEquals(title, trace.snapshot().actionHistoryLabel())
        }
    }

    @Test
    fun aGuessDoesNotBecomeAnActionBadge() {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }.apply {
            step("Action selected", InstantAction.TODOIST.id)
        }
        for ((outcome, label) in mapOf(
            "Dictated" to "Dictation",
            "Awaiting clarification" to "Clarification",
            "Canceled by voice" to "Canceled",
            "Action failed" to "No action",
        )) {
            trace.outcome = outcome
            assertEquals(label, trace.snapshot().actionHistoryLabel())
        }
    }
}
