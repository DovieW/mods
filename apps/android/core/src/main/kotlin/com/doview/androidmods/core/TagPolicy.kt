package com.doview.androidmods.core

import java.security.MessageDigest
import java.security.SecureRandom
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class RunTarget(
    val id: String, val parameters: Map<String, JsonPrimitive> = emptyMap(), val single: Boolean = false
)

@Serializable
data class LinkedTag(
    val key: String,
    val name: String,
    val target: RunTarget,
    val enabled: Boolean = true,
    val immediate: Boolean = false,
    val cooldown: Int = 5,
) {
    init {
        require(name.isNotBlank() && name.length <= 80 && cooldown in 0..3600)
        require(Regex("(uid|token)-[a-f0-9]{64}").matches(key))
    }
}

object TagPolicy {
    const val MIME = "application/vnd.doview.mods.tag"
    fun newToken() = ByteArray(24).also(SecureRandom()::nextBytes)
    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it) }
    fun token(bytes: ByteArray): String? = if (bytes.size == 24) "token-" + digest(bytes) else null
    fun uid(bytes: ByteArray): String? = if (bytes.size in 4..16 && bytes.any { it != 0.toByte() })
        "uid-" + digest(bytes) else null

    fun link(first: String?, second: String?): String {
        require(first != null && first.startsWith("uid-") && first == second) { "Scan the same stable tag twice" }
        return first
    }

    fun decide(tag: LinkedTag?, enabled: Boolean, unlocked: Boolean, busy: Boolean, elapsedMs: Long?): String = when {
        !enabled || tag == null || !tag.enabled -> "disabled"
        !unlocked -> "locked"
        busy -> "busy"
        elapsedMs != null && elapsedMs >= 0 && elapsedMs < tag.cooldown * 1000L -> "cooldown"
        tag.immediate -> "run"
        else -> "preview"
    }
}
