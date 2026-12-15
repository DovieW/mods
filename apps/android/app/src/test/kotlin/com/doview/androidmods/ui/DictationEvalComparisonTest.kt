package com.doview.androidmods.ui

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

class DictationEvalComparisonTest {
    @Test
    fun matchesDirectRunsAndSharedCompleteSamples() {
        val first = report("a", "sample", "A", "Baseline")
        val second = report("b", "sample", "B", "Baseline")
        val repeat = report("c", "sample", "A", "Baseline")
        val unrelated = report("other", "unrelated", "A", "Baseline")
        val incomplete = report("incomplete", "unrelated", "B", "Baseline", paired = 9)
        val direct = report("direct", null, "A", "B")
        val observations = evalObservations(listOf(first, second, repeat, unrelated, incomplete, direct))
            .groupBy { it.model.name }
        val matched = matchedEvalPair(EvalModelPair(observations.getValue("A"), observations.getValue("B")))
        assertEquals(setOf("direct", "a"), matched.first.map { it.run.id }.toSet())
        assertEquals(setOf("direct", "b"), matched.second.map { it.run.id }.toSet())
    }

    @Test
    fun neverInfersSharedAudioFromEqualSummaryCounts() {
        val observations = evalObservations(listOf(report("a", null, "A", "Baseline"), report("b", null, "B", "Baseline")))
            .groupBy { it.model.name }
        assertFalse(matchedEvalPair(EvalModelPair(observations.getValue("A"), observations.getValue("B"))).available)
    }

    @Test
    fun totalsUseReferenceWordsAndReportARangeOfRunMedians() {
        val reports = listOf(
            report("a", null, "A", "B", words = 100, edits = 5, median = 800),
            report("b", null, "A", "B", words = 300, edits = 9, median = 1400),
        )
        val totals = evalTotals(evalObservations(reports).filter { it.model.name == "A" })
        assertEquals(400L, totals.words)
        assertEquals(14L, totals.edits)
        assertEquals(800..1400, totals.runMediansMs)
        assertEquals(20, totals.completed)
    }

    private fun report(
        id: String,
        sample: String?,
        first: String,
        second: String,
        paired: Int = 10,
        words: Int = 200,
        edits: Int = 3,
        median: Int = 900,
    ): DictationEval {
        val sampleId = sample?.let { "\"$it\"" } ?: "null"
        return requireNotNull(parseEval(id, Json.parseToJsonElement("""
            {
              "sample_id": $sampleId, "comparison_mode": "file", "eligible_clips": 10, "paired_clips": $paired,
              "reference_words": $words, "batch_model": "$first", "candidate_model": "$second",
              "batch_edits": $edits, "candidate_edits": 0, "batch_failures": 0, "candidate_failures": 0,
              "batch_post_stop_p50_ms": $median, "candidate_post_stop_p50_ms": 550
            }
        """).jsonObject, null, hasClips = false))
    }
}
