package com.doview.androidmods.ui

import java.math.BigDecimal
import java.math.RoundingMode

internal data class EvalModelSetup(
    val model: String,
    val live: Boolean = false,
    val speed: String? = null,
    val delay: String? = null,
    val waitSeconds: Int? = null,
    val keywordHints: Int? = null,
    val configuration: String? = null,
) {
    val id get() = listOf(model, live, speed, delay, waitSeconds, keywordHints, configuration).joinToString("|")
    val name get() = displayEvalModel(model)
    val provider get() = when (model) {
        "gpt-4o-mini-transcribe", "gpt-transcribe", "gpt-live-transcribe" -> "OpenAI"
        "whisper-large-v3-turbo" -> "Groq"
        else -> null
    }
    val description get() = listOfNotNull(if (live) "Live" else "File", speed?.let { "${it}× replay" },
        delay?.let { "$it delay" }, waitSeconds?.let { "$it s wait limit" },
        keywordHints?.takeIf { it > 0 }?.let { "$it hints" }, configuration).joinToString(" · ")
}

internal data class EvalObservation(val run: DictationEval, val model: EvalModel, val first: Boolean) {
    val setup: EvalModelSetup
        get() = if (first || run.fileComparison) EvalModelSetup(model.name, configuration = model.configuration)
        else EvalModelSetup(
            model.name, live = true, speed = run.replaySpeed, delay = run.liveDelay,
            waitSeconds = run.liveWaitSeconds, keywordHints = run.keywordHints, configuration = model.configuration,
        )
    val audioSeconds: BigDecimal?
        get() = if (!first && run.fileComparison) run.candidateBillableSeconds ?: run.audioSeconds?.toBigDecimal()
        else run.audioSeconds?.toBigDecimal()
    val estimatedCost: BigDecimal?
        get() = audioSeconds?.let { seconds ->
            model.usdPerAudioMinute?.multiply(seconds)?.divide(BigDecimal.valueOf(60), 12, RoundingMode.HALF_UP)
        }
}

internal data class EvalModelPair(val first: List<EvalObservation>, val second: List<EvalObservation>) {
    val available get() = first.isNotEmpty() && second.isNotEmpty()
    val runs get() = (first + second).map { it.run }.distinctBy { it.id }
        .sortedWith(compareByDescending<DictationEval> { it.date }.thenByDescending { it.savedAt }.thenBy { it.id })
}

internal fun evalObservations(reports: List<DictationEval>): List<EvalObservation> =
    reports.flatMap { listOf(EvalObservation(it, it.batch, true), EvalObservation(it, it.candidate, false)) }

internal fun matchedEvalPair(all: EvalModelPair): EvalModelPair {
    val directRunIds = all.first.map { it.run.id }.toSet().intersect(all.second.map { it.run.id }.toSet())
    val directFirst = all.first.filter { it.run.id in directRunIds }
    val directSecond = all.second.filter { it.run.id in directRunIds }
    val directSamples = directFirst.mapNotNull { it.run.sampleId }.toSet()
    fun additionalSamples(observations: List<EvalObservation>) = observations.filter {
        it.run.sampleId != null && it.run.sampleId !in directSamples && it.run.paired > 0 && it.run.paired == it.run.attempted
    }.groupBy { it.run.sampleId }
    val firstSamples = additionalSamples(all.first)
    val secondSamples = additionalSamples(all.second)
    val sharedSamples = firstSamples.keys.intersect(secondSamples.keys)
    // A sample tested in separate runs contributes one observation per model.
    val additionalFirst = sharedSamples.map { firstSamples.getValue(it).first() }
    val additionalSecond = sharedSamples.map { secondSamples.getValue(it).first() }
    return EvalModelPair(directFirst + additionalFirst, directSecond + additionalSecond)
}

internal data class EvalTotals(
    val runs: Int,
    val attempted: Int,
    val completed: Int?,
    val paired: Int,
    val words: Long,
    val edits: Long,
    val runMediansMs: IntRange?,
    val typicalHourlyRate: BigDecimal?,
    val replayCost: BigDecimal?,
)

internal fun evalTotals(observations: List<EvalObservation>): EvalTotals {
    val scored = observations.filter { it.model.edits != null && it.run.referenceWords > 0 }
    val medians = observations.mapNotNull { it.model.medianMs }
    val complete = observations.mapNotNull { point ->
        point.model.failures?.let { (point.run.attempted - point.run.decodeFailures - it).coerceAtLeast(0) }
    }
    val rates = observations.mapNotNull { it.model.usdPerAudioMinute }.distinct()
    val costs = observations.mapNotNull { it.estimatedCost }
    return EvalTotals(
        runs = observations.size,
        attempted = observations.sumOf { it.run.attempted },
        completed = complete.takeIf { it.size == observations.size }?.sum(),
        paired = scored.sumOf { it.run.paired },
        words = scored.sumOf { it.run.referenceWords.toLong() },
        edits = scored.sumOf { it.model.edits!!.toLong() },
        runMediansMs = medians.minOrNull()?.let { it..medians.max() },
        typicalHourlyRate = rates.singleOrNull()?.multiply(BigDecimal.valueOf(60)),
        replayCost = costs.takeIf { it.size == observations.size }?.fold(BigDecimal.ZERO, BigDecimal::add),
    )
}
