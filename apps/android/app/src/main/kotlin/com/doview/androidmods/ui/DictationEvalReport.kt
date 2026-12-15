package com.doview.androidmods.ui

import android.content.Context
import android.content.res.AssetManager
import java.io.File
import java.math.BigDecimal
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

private const val EVAL_FOLDER = "dictation-evals"

internal data class DictationEval(
    val id: String,
    val date: String,
    val savedAt: Long,
    val sampleId: String?,
    val title: String,
    val hasClips: Boolean,
    val eligible: Int,
    val attempted: Int,
    val paired: Int,
    val referenceWords: Int,
    val audioSeconds: Int?,
    val replaySpeed: String?,
    val workers: Int?,
    val historyRows: Int?,
    val missingAudioRows: Int?,
    val invalidReferenceRows: Int?,
    val liveDelay: String?,
    val liveWaitSeconds: Int?,
    val keywordHints: Int?,
    val decodeFailures: Int,
    val pricingCheckedOn: String?,
    val batch: EvalModel,
    val candidate: EvalModel,
    val candidateName: String,
    val candidateBillableSeconds: BigDecimal?,
    val fileComparison: Boolean,
    val candidateWins: Int?,
    val ties: Int?,
    val candidateLosses: Int?,
    val groups: List<EvalClipGroup>,
) {
    val comparisonLabel get() = if (fileComparison) "File vs. file" else "File vs. live"
}

internal data class EvalModel(
    val name: String,
    val configuration: String?,
    val failures: Int?,
    val edits: Int?,
    val exact: Int?,
    val medianMs: Int?,
    val tailMs: Int?,
    val usdPerAudioMinute: BigDecimal?,
    val failureReasons: Map<String, Int>,
) {
    val displayName get() = displayEvalModel(name)
}

internal fun displayEvalModel(name: String): String = when (name) {
    "gpt-4o-mini-transcribe" -> "GPT-4o Mini Transcribe"
    "gpt-transcribe" -> "GPT-Transcribe"
    "gpt-live-transcribe" -> "GPT-Live-Transcribe"
    "whisper-large-v3-turbo" -> "Whisper Large V3 Turbo"
    else -> name
}

internal data class EvalClipGroup(val title: String, val clips: Int, val batchEdits: Int, val candidateEdits: Int)

internal fun loadDictationEvals(context: Context): List<DictationEval> {
    val assets = context.assets
    val pricingFile = "pricing.json"
    val pricing = assets.readJson("$EVAL_FOLDER/$pricingFile")
    val directory = File(context.filesDir, EVAL_FOLDER)
    val bundled = assets.list(EVAL_FOLDER).orEmpty().filterNot { it == pricingFile }.mapNotNull { file ->
        assets.readJson("$EVAL_FOLDER/$file")?.let { parseEval(file, it, pricing, clipFile(directory, file).isFile) }
    }
    val local = directory.listFiles().orEmpty().filter { it.isFile && it.name.endsWith("-aggregate.json") }.mapNotNull { file ->
        runCatching {
            val report = Json.parseToJsonElement(file.readText()) as? JsonObject
            report?.let { parseEval(file.name, it, pricing, clipFile(directory, file.name).isFile) }
        }.getOrNull()
    }
    val packagedSamples = bundled.associate { it.id to it.sampleId }
    return (local.map { run ->
        if (run.sampleId != null) run else run.copy(sampleId = packagedSamples[run.id])
    } + bundled).distinctBy { it.id }.sortedWith(compareByDescending<DictationEval> { it.date }
        .thenByDescending { it.savedAt }
        .thenByDescending { it.fileComparison }
        .thenBy { it.replaySpeed?.toDoubleOrNull() ?: Double.MAX_VALUE }.thenBy { it.id })
}

private fun clipFile(directory: File, summary: String) = File(directory, summary.removeSuffix(".json") + ".clips.json")

private val clipJson = Json { ignoreUnknownKeys = true }

internal fun loadEvalClips(context: Context, report: DictationEval): List<EvalClip> {
    if (!report.hasClips) return emptyList()
    val file = clipFile(File(context.filesDir, EVAL_FOLDER), report.id)
    return clipJson.decodeFromString(file.readText())
}

@Serializable
internal data class EvalClip(
    val number: Int,
    val audioMs: Long,
    val reference: String,
    val failure: String? = null,
    val batch: EvalClipAttempt,
    val candidate: EvalClipAttempt,
) {
    val failed get() = failure != null || batch.failure != null || candidate.failure != null
}

@Serializable
internal data class EvalClipAttempt(
    val text: String? = null,
    val edits: Int? = null,
    val waitMs: Long? = null,
    val failure: String? = null,
)

private fun AssetManager.readJson(file: String): JsonObject? = runCatching {
    open(file).bufferedReader().use { Json.parseToJsonElement(it.readText()) as? JsonObject }
}.getOrNull()

internal fun parseEval(file: String, report: JsonObject, pricing: JsonObject?, hasClips: Boolean): DictationEval? {
    val eligible = report.number("eligible_clips") ?: return null
    val speed = report.label("replay_speed")
    val fileComparison = report.label("comparison_mode") == "file"
    val candidateKey = if (fileComparison) "candidate" else "live"
    val candidateName = if (fileComparison) report.label("candidate_provider") ?: "Candidate" else "Live"
    val title = if (fileComparison) {
        if (report.label("candidate_model") == "whisper-large-v3-turbo" && candidateName == "Groq") "Groq Turbo" else candidateName
    } else when (speed?.toDoubleOrNull()) {
        1.0 -> "Live at normal speed"
        2.0 -> "Live at double speed"
        else -> speed?.let { "Live at ${it}× speed" } ?: "Live replay"
    }
    val groups = listOf("under_5s" to "<5 s", "5_to_under_15s" to "5–15 s", "at_least_15s" to "15 s+")
        .mapNotNull { (key, label) ->
            val group = report[key] as? JsonObject ?: return@mapNotNull null
            EvalClipGroup(
                label,
                group.number("clips") ?: return@mapNotNull null,
                group.number("batch_edits") ?: return@mapNotNull null,
                group.number("${candidateKey}_edits") ?: return@mapNotNull null,
            )
        }
    val rates = pricing?.get("usd_per_audio_minute") as? JsonObject
    return DictationEval(
        id = file,
        date = file.take(10),
        savedAt = (report["saved_at_epoch_ms"] as? JsonPrimitive)?.longOrNull ?: 0,
        sampleId = report.label("sample_id"),
        title = report.label("run_label") ?: title,
        hasClips = hasClips,
        eligible = eligible,
        attempted = report.number("attempted_clips") ?: eligible,
        paired = report.number("paired_clips") ?: return null,
        referenceWords = report.number("reference_words") ?: 0,
        audioSeconds = report.number("audio_seconds"),
        replaySpeed = speed,
        workers = report.number("workers"),
        historyRows = report.number("history_rows"),
        missingAudioRows = report.number("missing_audio_rows"),
        invalidReferenceRows = report.number("invalid_reference_rows"),
        liveDelay = report.label("live_delay"),
        liveWaitSeconds = if (fileComparison) null else when (report.label("observe_late_completions")) {
            "true" -> 35
            "false" -> 8
            else -> null
        },
        keywordHints = report.number("keyword_hints"),
        decodeFailures = report.number("decode_failures") ?: 0,
        pricingCheckedOn = pricing?.label("checked_on"),
        batch = report.model("batch", "post_stop", "File model", rates),
        candidate = report.model(candidateKey, if (fileComparison) "post_stop" else "post_commit", candidateName, rates),
        candidateName = candidateName,
        candidateBillableSeconds = report.label("candidate_billable_audio_seconds")?.toBigDecimalOrNull(),
        fileComparison = fileComparison,
        candidateWins = report.number("${candidateKey}_wins"),
        ties = report.number("ties"),
        candidateLosses = report.number("${candidateKey}_losses"),
        groups = groups,
    )
}

private fun JsonObject.model(key: String, timeMetric: String, label: String, rates: JsonObject?): EvalModel {
    val reasons = get("${key}_failure_reasons") as? JsonObject
    val name = label("${key}_model") ?: label
    return EvalModel(
        name = name,
        configuration = label("${key}_configuration"),
        failures = number("${key}_failures"),
        edits = number("${key}_edits"),
        exact = number("${key}_exact"),
        medianMs = number("${key}_${timeMetric}_p50_ms")?.takeIf { it >= 0 },
        tailMs = number("${key}_${timeMetric}_p95_ms")?.takeIf { it >= 0 },
        usdPerAudioMinute = rates?.label(name)?.toBigDecimalOrNull()?.takeIf { it.signum() >= 0 },
        failureReasons = reasons.orEmpty().mapNotNull { (reason, count) ->
            (count as? JsonPrimitive)?.intOrNull?.let { reason to it }
        }.toMap(),
    )
}

private fun JsonObject.number(key: String) = (get(key) as? JsonPrimitive)?.intOrNull
private fun JsonObject.label(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
