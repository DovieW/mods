package com.doview.androidmods.dictation

import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.settings.ProviderConfig
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer

class TranscriberTest {
    @Test
    fun appendsTranscriptionPathOnceAndPreservesCompatiblePrefixes() {
        assertEquals("https://example.test/custom/v1/audio/transcriptions",
            Transcriber.endpoint("https://example.test/custom/v1/").toString())
        assertEquals("https://example.test/custom/v1/audio/transcriptions",
            Transcriber.endpoint("https://example.test/custom/v1/audio/transcriptions").toString())
    }

    @Test
    fun rejectsCleartextAndEmbeddedCredentials() {
        assertFails { Transcriber.endpoint("http://example.test/v1") }
        assertFails { Transcriber.endpoint("https://account:password@example.test/v1") }
    }

    @Test
    fun groqTurboUsesTheAuthenticatedFileTranscriptionEndpoint() = runBlocking {
        val provider = ProviderConfig(ProviderConfig.GROQ_ENDPOINT, ProviderConfig.GROQ_TURBO, "test-credential")
        assertFalse(provider.copy(token = "").ready)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            assertEquals("https://api.groq.com/openai/v1/audio/transcriptions", request.url.toString())
            assertEquals("Bearer test-credential", request.header("Authorization"))
            assertEquals("POST", request.method)
            val buffer = Buffer()
            requireNotNull(request.body).writeTo(buffer)
            val body = buffer.readUtf8()
            assertTrue(body.contains("name=\"model\"\r\n\r\nwhisper-large-v3-turbo"))
            assertTrue(body.contains("name=\"file\"; filename=\"recording.wav\""))
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("{\"text\":\"Test transcript\"}".toResponseBody("application/json".toMediaType())).build()
        }.build()
        val file = File.createTempFile("groq-transcription", ".wav")
        try {
            file.writeText("sample")
            assertEquals("Test transcript", Transcriber(client).transcribe(provider, file, DictationSettings()))
        } finally {
            file.delete()
        }
    }
}
