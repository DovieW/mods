package com.doview.androidmods.actions

import com.doview.androidmods.settings.ProviderConfig
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

class ActionPrefixTest {
    @Test
    fun fileModelGetsUpToThreeSecondsAndShortRecordingsWork() = runBlocking {
        suspend fun captured(count: Int): ShortArray {
            val sent = CompletableDeferred<ShortArray>()
            val prefix = ActionPrefix(
                this, { ProviderConfig(ProviderConfig.OPENAI_ENDPOINT, "gpt-transcribe", "test-key") },
                "", "", keepFullTranscript = false, routeActions = true,
                fileTranscription = { samples ->
                    sent.complete(samples)
                    ""
                },
            ) {}
            try {
                repeat(count) { frame -> prefix.offer(ShortArray(16_000) { (frame + 1).toShort() }, 16_000) }
                if (count < 3) prefix.finishInput()
                return withTimeout(3_000) { sent.await() }
            } finally {
                prefix.cancel()
            }
        }

        val limited = captured(4)
        assertEquals(48_000, limited.size)
        assertEquals(3, limited.last().toInt())
        assertContentEquals(ShortArray(16_000) { 1 }, captured(1))
    }

    @Test
    fun openingAudioUsesMonoPcmWavWithoutChangingSamples() {
        val file = File.createTempFile("actions-audio", ".wav")
        try {
            val samples = shortArrayOf(0, -2000, 2000)
            writeActionAudio(file, samples)
            val bytes = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
            assertEquals(16_000, bytes.getInt(24))
            assertEquals(1, bytes.getShort(22).toInt())
            assertEquals(16, bytes.getShort(34).toInt())
            assertEquals(6, bytes.getInt(40))
            val decoded = ShortArray(samples.size) { bytes.getShort(44 + it * 2) }
            assertContentEquals(samples, decoded)
        } finally {
            file.delete()
        }
    }
}
