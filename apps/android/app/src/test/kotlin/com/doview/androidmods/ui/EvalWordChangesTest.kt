package com.doview.androidmods.ui

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class EvalWordChangesTest {
    @Test
    fun ignoresCapitalizationAndPunctuationLikeTheEvaluator() {
        assertTrue(evalWordChanges("Call Sam, tomorrow!", "call sam tomorrow").isEmpty())
        assertEquals(
            listOf(EvalWordChange("tomorrow", "today")),
            evalWordChanges("Call Sam tomorrow.", "Call Sam today."),
        )
    }

    @Test
    fun keepsInsertionsAndDeletionsInTranscriptOrder() {
        assertEquals(
            listOf(EvalWordChange(null, "please"), EvalWordChange("tomorrow", null)),
            evalWordChanges("Call Sam this morning tomorrow", "Please call Sam this morning"),
        )
        assertEquals(
            listOf(EvalWordChange("שלום", null)),
            evalWordChanges("שלום", ""),
        )
    }
}
