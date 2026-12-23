package com.doview.androidmods.bluetooth

import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal enum class HandoffAction(val path: String, val command: String) {
    RELEASE("/v1/bluetooth/release", "release"),
    CONNECT("/v1/bluetooth/connect", "connect"),
    VIDEO_TARGET("/v1/bluetooth/video-target", "video-target"),
    VIDEO_RELEASE("/v1/bluetooth/video-release", "release"),
}

internal data class HandoffReply(val code: Int, val state: String, val address: String? = null) {
    fun send(output: OutputStream) {
        val reason = when (code) {
            200 -> "OK"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            404 -> "Not Found"
            409 -> "Conflict"
            422 -> "Unprocessable Entity"
            504 -> "Gateway Timeout"
            else -> "Service Unavailable"
        }
        val body = JsonObject(buildMap {
            put("state", JsonPrimitive(state))
            if (address != null) put("address", JsonPrimitive(address))
        }).toString()
        output.write(("HTTP/1.1 $code $reason\r\nContent-Type: application/json\r\n" +
            "Content-Length: ${body.length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n$body").encodeToByteArray())
        output.flush()
    }
}

internal class HandoffHttp(private val token: String) {
    suspend fun handle(
        input: InputStream,
        operate: suspend (HandoffAction, String) -> HandoffReply,
    ): HandoffReply {
        val request = try { input.line(256).split(' ') } catch (_: IllegalArgumentException) { return malformed }
        if (request.size != 3 || request[0] != "POST" || request[2] !in setOf("HTTP/1.0", "HTTP/1.1")) return malformed
        val action = HandoffAction.entries.find { it.path == request[1] } ?: return HandoffReply(404, "unknown_endpoint")
        val headers = mutableMapOf<String, String>()
        try {
            repeat(24) {
                val line = input.line(1024)
                if (line.isEmpty()) return authenticated(action, headers, input, operate)
                val split = line.indexOf(':')
                require(split > 0)
                val name = line.substring(0, split).lowercase()
                require(name.matches(Regex("[a-z0-9-]+")))
                require(headers.put(name, line.substring(split + 1).trim()) == null)
            }
        } catch (_: IllegalArgumentException) {
            return malformed
        }
        return malformed
    }

    private suspend fun authenticated(
        action: HandoffAction,
        headers: Map<String, String>,
        input: InputStream,
        operate: suspend (HandoffAction, String) -> HandoffReply,
    ): HandoffReply {
        val authorization = headers["authorization"].orEmpty()
        if (!MessageDigest.isEqual(authorization.encodeToByteArray(), "Bearer $token".encodeToByteArray())) {
            return HandoffReply(401, "unauthorized")
        }
        if (headers.containsKey("transfer-encoding")) return malformed
        val length = headers["content-length"]?.toIntOrNull()?.takeIf { it in 1..128 } ?: return malformed
        val payload = ByteArray(length)
        var read = 0
        while (read < length) {
            val count = input.read(payload, read, length - read)
            if (count < 0) return malformed
            read += count
        }
        if (action == HandoffAction.VIDEO_TARGET) {
            if (payload.decodeToString() != "{}") return malformed
            return operate(action, "")
        }
        val address = runCatching {
            val objectValue = Json.parseToJsonElement(payload.decodeToString()) as JsonObject
            require(objectValue.keys == setOf("address"))
            (objectValue["address"] as JsonPrimitive).also { require(it.isString) }.content.takeIf(addressPattern::matches)
        }.getOrNull() ?: return malformed
        return operate(action, address)
    }

    private fun InputStream.line(max: Int): String {
        val line = StringBuilder()
        repeat(max) {
            val byte = read()
            require(byte in 0..127)
            if (byte == 10) {
                require(line.endsWith('\r'))
                return line.dropLast(1).toString()
            }
            line.append(byte.toChar())
        }
        throw IllegalArgumentException("Header too long")
    }

    private companion object {
        val malformed = HandoffReply(400, "invalid_request")
        val addressPattern = Regex("([0-9A-F]{2}:){5}[0-9A-F]{2}")
    }
}
