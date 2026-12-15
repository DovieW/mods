package com.doview.androidmods.dictation

import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.settings.ProviderConfig
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.Response

class Transcriber(
    private val client: OkHttpClient = OkHttpClient.Builder().callTimeout(120, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).build(),
) {
    suspend fun transcribe(provider: ProviderConfig, audio: File, settings: DictationSettings): String {
        require(provider.ready) { "Configure your transcription provider" }
        val url = endpoint(provider.endpoint)
        val mime = when (audio.extension.lowercase()) {
            "m4a", "mp4" -> "audio/mp4"
            "mp3" -> "audio/mpeg"
            "ogg", "opus" -> "audio/ogg"
            "flac" -> "audio/flac"
            "webm" -> "audio/webm"
            else -> "audio/wav"
        }
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("model", provider.model)
            .addFormDataPart("file", "recording.${audio.extension}", audio.asRequestBody(mime.toMediaType()))
        if (settings.vocabulary.isNotBlank()) body.addFormDataPart("prompt", settings.vocabulary)
        if (settings.language.isNotBlank()) body.addFormDataPart("language", settings.language)
        val request = Request.Builder().url(url).post(body.build())
        if (provider.token.isNotBlank()) request.header("Authorization", "Bearer ${provider.token}")
        return suspendCancellableCoroutine { continuation ->
            val call = client.newCall(request.build())
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(IOException("Transcription provider could not be reached"))
                }

                override fun onResponse(call: Call, response: Response) {
                    val result = runCatching {
                        response.use {
                            if (!it.isSuccessful) throw IOException("Transcription failed (HTTP ${it.code})")
                            Json.parseToJsonElement(it.peekBody(1024 * 1024L).string()).jsonObject
                                .getValue("text").jsonPrimitive.content.trim()
                        }
                    }
                    if (continuation.isActive) continuation.resumeWith(result)
                }
            })
        }
    }

    companion object {
        fun endpoint(base: String): okhttp3.HttpUrl {
            val url = base.trim().toHttpUrl()
            require(url.isHttps && url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.fragment == null) {
                "Use an HTTPS endpoint without credentials or query parameters"
            }
            val path = url.encodedPath.trimEnd('/')
            return if (path.endsWith("/audio/transcriptions")) url
            else url.newBuilder().encodedPath("$path/audio/transcriptions").build()
        }
    }
}
