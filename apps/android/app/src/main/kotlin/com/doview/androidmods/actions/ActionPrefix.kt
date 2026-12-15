package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.settings.ProviderConfig
import com.doview.androidmods.history.DictationRunTrace
import com.doview.androidmods.history.FULL_RECORDING
import com.doview.androidmods.history.OPENING_AUDIO
import com.doview.androidmods.history.OPENING_SPEECH
import com.doview.androidmods.history.TranscriptionAttempt
import com.doview.androidmods.history.transcriptionFailure
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** One realtime session serves the early decision and, when selected, the final dictation. */
internal class ActionPrefix(
    scope: CoroutineScope,
    provider: suspend () -> ProviderConfig,
    language: String,
    vocabulary: String,
    private val keepFullTranscript: Boolean,
    routeActions: Boolean,
    inAssistantChat: Boolean = false,
    fileTranscription: (suspend (ShortArray) -> String)? = null,
    private val observe: ((String, String?) -> Unit)? = null,
    private val trace: DictationRunTrace? = null,
    private val transcriptionStage: String = if (keepFullTranscript) FULL_RECORDING else OPENING_AUDIO,
    screenImage: suspend () -> ActionImage? = { null },
    actionSettings: () -> InstantActionsSettings = { DEFAULT_ACTION_SETTINGS },
    observeProgress: ((ActionProgress) -> Unit)? = null,
    recentHistory: suspend () -> DecisionHistory? = { null },
    preview: (String?) -> Unit,
) {
    init {
        require(fileTranscription == null || !keepFullTranscript)
    }

    private val frames = Channel<ShortArray>(200)
    private val routed = CompletableDeferred<RoutedPrefix?>()
    private val finalText = CompletableDeferred<String?>()
    private val reachedPrefix = CompletableDeferred<Unit>()
    @Volatile private var accepting = true
    @Volatile private var dropped = false
    private var received = 0

    private val worker = scope.launch(Dispatchers.IO) {
        var attempt: TranscriptionAttempt? = null
        var audioMs = 0L
        fun finishAttempt(text: String?, failure: String? = null) {
            attempt?.complete(text, audioMs, failure)
            attempt = null
        }
        try {
            val settings = provider()
            val router = ActionRouter.from(settings, trace = trace, screenImage = screenImage,
                actionSettings = actionSettings, observeProgress = observeProgress, recentHistory = recentHistory) ?: run {
                report("OpenAI unavailable", "Configure OpenAI for Live transcription and action routing")
                return@launch
            }
            suspend fun routePrefix(text: String, source: String, coversRecording: Boolean = false) {
                if (text.isBlank()) return
                report("Opening transcript ready", source)
                trace?.speech(OPENING_SPEECH, source, text)
                val route = withTimeoutOrNull(2500) {
                    router.classify(text, partial = !coversRecording, stage = "Opening audio", inAssistantChat = inAssistantChat)
                }
                val title = route?.takeUnless { it.needsContext ||
                    it.domain in setOf(ActionDomain.DICTATION, ActionDomain.CANCEL, ActionDomain.NEEDS_CONTEXT) }?.domain?.title
                routed.complete(RoutedPrefix(text, route))
                report("Opening decision ready", listOfNotNull(route?.domain?.title, route?.action?.id)
                    .joinToString(" · ").ifBlank { "No decision returned" })
                withContext(Dispatchers.Main.immediate) { preview(title) }
            }

            if (fileTranscription != null) {
                val audio = ShortArray(SAMPLE_LIMIT)
                var size = 0
                for (frame in frames) {
                    frame.copyInto(audio, size)
                    size += frame.size
                }
                if (!dropped && size > 0) {
                    routePrefix(fileTranscription(audio.copyOf(size)), "Opening file clip · ${size * 1000L / 16_000} ms",
                        coversRecording = size < SAMPLE_LIMIT)
                }
                return@launch
            }

            val converter = Pcm16To24()
            val vocabularyHints = liveVocabulary(vocabulary)
            val keywords = if (routeActions) (listOf("Todoist", "Obsidian") + vocabularyHints).distinct().take(64)
                else vocabularyHints
            attempt = trace?.takeIf { it.instantAction }?.let {
                TranscriptionAttempt(it, transcriptionStage, settings.copy(model = "gpt-live-transcribe"))
            }
            val live = LiveCommandTranscript(settings.token, keywords, language)
            report("Realtime connection requested", "gpt-live-transcribe")

            val hints = if (routeActions) launch {
                live.partial.collect { text ->
                    withContext(Dispatchers.Main.immediate) {
                        preview(CommandPhrases.preview(text)?.takeIf { actionSettings().allows(it) }?.domain?.title)
                    }
                }
            } else null
            val earlyRoute = if (keepFullTranscript && routeActions) launch {
                reachedPrefix.await()
                try {
                    val text = withTimeoutOrNull(900) { live.partial.first(String::isNotBlank) }.orEmpty()
                    if (text.isNotBlank()) routePrefix(text, "Live snapshot around 3 seconds")
                    else report("No live opening transcript", "The stream had no text ready for the early decision")
                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) {
                    routed.complete(null)
                }
            } else null
            try {
                val batch = ByteArrayOutputStream(9600)
                fun flush() {
                    if (batch.size() == 0) return
                    val pcm = batch.toByteArray()
                    live.append(pcm, pcm.size)
                    batch.reset()
                }
                for (samples in frames) {
                    if (live.failed || dropped) {
                        report("Realtime stopped", if (dropped) "Audio queue overflow" else "Stream failed")
                        return@launch
                    }
                    batch.write(converter.convert(samples))
                    audioMs = converter.outputSamples * 1000L / 24_000
                    if (batch.size() >= 4800) flush()
                    if (converter.outputSamples >= 71_999 && !reachedPrefix.isCompleted) {
                        flush()
                        reachedPrefix.complete(Unit)
                        report("Opening audio captured", "3 seconds")
                    }
                }
                if (dropped) return@launch
                flush()
                val text = live.finish(converter.outputSamples)
                finishAttempt(text)
                if (keepFullTranscript) {
                    finalText.complete(text.takeIf(String::isNotBlank))
                    if (reachedPrefix.isCompleted) earlyRoute?.join()
                } else if (routeActions) routePrefix(text, "Opening live clip · $audioMs ms")
            } finally {
                earlyRoute?.cancel()
                hints?.cancel()
                live.close()
            }
        } catch (failure: CancellationException) {
            finishAttempt(null, "Canceled")
            throw failure
        } catch (failure: Exception) {
            if (attempt != null) finishAttempt(null, transcriptionFailure(failure))
            report(if (fileTranscription == null) "Realtime failed" else "Instant Actions transcription failed",
                failure.javaClass.simpleName)
            // The original recording is still available for the normal file transcription path.
        } finally {
            finishAttempt(null)
            accepting = false
            frames.cancel()
            routed.complete(null)
            finalText.complete(null)
        }
    }

    private suspend fun report(name: String, detail: String) {
        val listener = observe ?: return
        withContext(Dispatchers.Main.immediate) { listener(name, detail) }
    }

    fun offer(samples: ShortArray, count: Int) {
        if (!accepting) return
        val kept = if (keepFullTranscript) count else minOf(count, SAMPLE_LIMIT - received)
        if (kept <= 0) return
        if (frames.trySend(samples.copyOf(kept)).isFailure) {
            dropped = true
            finishInput()
            return
        }
        if (!keepFullTranscript) {
            received += kept
            if (received == SAMPLE_LIMIT) finishInput()
        }
    }

    fun finishInput() {
        accepting = false
        frames.close()
    }

    suspend fun route(): RoutedPrefix? = withTimeoutOrNull(750) { routed.await() }

    suspend fun transcript(): String? = if (keepFullTranscript) finalText.await() else null

    fun cancel() {
        accepting = false
        worker.cancel()
        frames.cancel()
        routed.complete(null)
        finalText.complete(null)
    }

    private companion object {
        const val SAMPLE_LIMIT = 3 * 16_000
    }
}

/** Sample times are in thirds of a 16 kHz input period. Output advances by two thirds. */
internal class Pcm16To24 {
    private var sourceTime = 0
    private var outputTime = 0
    private var previous = 0
    var outputSamples = 0
        private set

    fun convert(samples: ShortArray): ByteArray {
        val bytes = ByteArray(samples.size * 3 + 2)
        var next = 0
        for (sample in samples) {
            while (outputTime <= sourceTime) {
                val value = sample.toInt() + (previous - sample) * (sourceTime - outputTime) / 3
                bytes[next++] = value.toByte()
                bytes[next++] = (value shr 8).toByte()
                outputTime += 2
                outputSamples++
            }
            previous = sample.toInt()
            sourceTime += 3
        }
        return bytes.copyOf(next)
    }
}
