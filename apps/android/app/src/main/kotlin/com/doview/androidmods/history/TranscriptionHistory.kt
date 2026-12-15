package com.doview.androidmods.history

import com.doview.androidmods.settings.ProviderConfig
import kotlinx.coroutines.CancellationException
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal const val ACTION_PHRASE = "Action phrase recognized"
internal const val OPENING_SPEECH = "Opening speech used"
internal const val FINAL_SPEECH = "Full transcript used"
internal const val TRANSCRIPTION = "Transcription"
internal const val OPENING_AUDIO = "Opening audio"
internal const val FULL_RECORDING = "Full recording"
internal const val VOICE_REPLY = "Voice reply"

internal fun List<DictationRunStep>.savedOpeningSpeech(): ActionSpeechSnapshot? =
    asReversed().firstNotNullOfOrNull { step ->
        step.speech?.takeIf { step.name == OPENING_SPEECH && it.text.isNotBlank() }
    } ?: asReversed().firstNotNullOfOrNull { step ->
        step.call?.takeIf { step.name == TRANSCRIPTION && it.stage == OPENING_AUDIO }
            ?.output?.takeIf(String::isNotBlank)?.let { ActionSpeechSnapshot(it, "Opening clip transcript") }
    }

internal class TranscriptionAttempt(
    private val trace: DictationRunTrace,
    stage: String,
    provider: ProviderConfig,
) {
    private val call = ActionRunCall(stage, provider.endpoint.toHttpUrlOrNull()?.host.orEmpty(), provider.model)
    private val index = trace.startActionCall(TRANSCRIPTION, call)

    fun complete(text: String?, audioMs: Long?, failure: String? = null) {
        val output = text?.take(12_000)?.takeIf(String::isNotBlank)
        trace.finishActionCall(index, call.copy(
            audioMs = audioMs,
            result = failure ?: if (output == null) "No transcript returned" else "Transcript ready",
            output = output,
            failed = output == null && failure != "Canceled",
        ))
    }
}

internal suspend inline fun DictationRunTrace?.recordTranscription(
    stage: String,
    provider: ProviderConfig,
    audioMs: Long?,
    request: () -> String,
): String {
    val attempt = this?.takeIf { it.instantAction }?.let { TranscriptionAttempt(it, stage, provider) }
    return try {
        request().also { attempt?.complete(it, audioMs) }
    } catch (failure: CancellationException) {
        attempt?.complete(null, audioMs, "Canceled")
        throw failure
    } catch (failure: Exception) {
        if (attempt != null) attempt.complete(null, audioMs, transcriptionFailure(failure))
        throw failure
    }
}

internal fun transcriptionFailure(failure: Exception): String =
    Regex("HTTP [0-9]{3}").find(failure.message.orEmpty())?.value
        ?: if (failure is java.io.IOException) "Request failed" else "Transcription failed"
