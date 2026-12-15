package com.doview.androidmods.core.remotesend

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

const val CHUNK_BYTES = 4 * 1024 * 1024
const val MAX_SEND_BYTES = 1L shl 30
val remoteJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }
private val encoder = Base64.getUrlEncoder().withoutPadding()
fun b64(bytes: ByteArray): String = encoder.encodeToString(bytes)
fun unb64(value: String): ByteArray = Base64.getUrlDecoder().decode(value).also {
    require(b64(it) == value) { "Invalid Remote Send encoding" }
}
fun canonicalId(value: String): UUID = UUID.fromString(value).also {
    require(it.toString() == value && it.version() == 4) { "Invalid Remote Send ID" }
}

@Serializable
data class Invite(val version: Int, val url: String, val pair_id: String, val token: String, val key: String, val expires_at: Long)

@Serializable
data class Item(val kind: String, val name: String, val mime: String, val bytes: Long, val sha256: String)

@Serializable
data class Manifest(
    val id: String, val action: String, val folder: String?, val items: List<Item>,
    val enter_after_paste: Boolean = false, val select_all_before_paste: Boolean = false,
    val paste_session: String? = null,
)

@Serializable
data class CreateTransfer(val id: String, val action: String, val bytes: Long, val manifest: String, val paste_session: String?)

@Serializable
data class TransferStatus(
    val id: String,
    val pair_id: String,
    val state: String,
    val parts: List<Int> = emptyList(),
    val signature: String? = null,
)

@Serializable
data class Capabilities(val name: String, val online: Boolean, val session: String?,
    val folders: List<String> = emptyList(), val can_queue: Boolean = false, val paste_controls: Boolean = false)

class TransferCrypto(key: ByteArray, private val id: String) {
    private val salt = canonicalId(id).let { ByteBuffer.allocate(16).putLong(it.mostSignificantBits).putLong(it.leastSignificantBits).array() }
    private val extract = hmac(salt, key.also { require(it.size == 32) })
    private val payloadKey = expand("payload")
    private val resultKey = expand("result")

    private fun expand(purpose: String) = hmac(extract, "remote-send/v1/$purpose".encodeToByteArray() + byteArrayOf(1))

    fun encrypt(index: Int, bytes: ByteArray, size: Int = bytes.size): ByteArray {
        require(index >= 0 && size in 0..CHUNK_BYTES)
        return cipher(Cipher.ENCRYPT_MODE, index).doFinal(bytes, 0, size)
    }

    fun decrypt(index: Int, ciphertext: ByteArray): ByteArray = cipher(Cipher.DECRYPT_MODE, index).doFinal(ciphertext)

    private fun cipher(mode: Int, index: Int) = Cipher.getInstance("AES/GCM/NoPadding").apply {
        val nonce = ByteBuffer.allocate(12).putInt(8, index).array()
        init(mode, SecretKeySpec(payloadKey, "AES"), GCMParameterSpec(128, nonce))
    }

    fun focus(signature: String): Pair<Long, Int> {
        val data = unb64(signature)
        require(data.size == 32)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(expand("focus"), "AES"), GCMParameterSpec(128, data, 0, 12))
        val value = ByteBuffer.wrap(cipher.doFinal(data, 12, 20)).int
        return (value ushr 8).toLong() to (value and 255)
    }

    fun validReceipt(state: String, signature: String): Boolean = runCatching {
        MessageDigest.isEqual(hmac(resultKey, "$id\n$state".encodeToByteArray()), unb64(signature))
    }.getOrDefault(false)

    private fun hmac(key: ByteArray, content: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key, "HmacSHA256"))
        doFinal(content)
    }
}
