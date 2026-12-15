package com.doview.androidmods.actions

import android.os.SystemClock
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.settings.ProviderConfig
import dev.patrickgold.florisboard.dictate.audio.AudioDecode
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal fun liveVocabulary(vocabulary: String): List<String> =
    vocabulary.split('\n', ',', ';').map(String::trim).filter(String::isNotBlank).take(64)

internal fun liveReplayElapsedMs(samplesSent: Int, speed: Int): Long =
    samplesSent * 1_000L / (AudioDecode.TARGET_SAMPLE_RATE * speed)

internal suspend fun replayRecordingWithLive(
    provider: ProviderConfig,
    file: File,
    settings: DictationSettings,
): String = withContext(Dispatchers.IO) {
    require(provider.openAi && provider.token.isNotBlank()) { "Configure OpenAI for Live transcription" }
    val audio = AudioDecode.decodeToMono16k(file)
    val converter = Pcm16To24()
    val frameSize = AudioDecode.TARGET_SAMPLE_RATE / 10
    LiveCommandTranscript(provider.token, liveVocabulary(settings.vocabulary), settings.language).use { live ->
        val started = SystemClock.elapsedRealtime()
        var offset = 0
        while (offset < audio.size && !live.failed) {
            currentCoroutineContext().ensureActive()
            val count = minOf(frameSize, audio.size - offset)
            val frame = ShortArray(count) { index ->
                (audio[offset + index].coerceIn(-1f, 32767f / 32768f) * 32768).toInt().toShort()
            }
            val bytes = converter.convert(frame)
            live.append(bytes, bytes.size)
            offset += count
            val target = started + liveReplayElapsedMs(offset, settings.liveReplaySpeed)
            delay((target - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        }
        live.finish(converter.outputSamples)
    }
}
