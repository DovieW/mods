package com.doview.androidmods.core.remotesend

import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.desktopIds
import com.doview.androidmods.core.sharedModels
import java.nio.ByteBuffer
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val legacyCapabilities = setOf("clipboard", "file", "paste")
val availableCapabilities = legacyCapabilities + "preferences"

@Serializable
data class SignedRoute(
    val kind: String,
    val url: String,
    val pair_id: String,
    val token: String,
    val expires_at: Long,
    val proof: String,
)

@Serializable
data class ScopedInvitation(
    val version: Int,
    val device_id: String,
    val allow: List<String>,
    val routes: List<SignedRoute>,
    val key: String? = null,
)

@Serializable
data class PreferenceEnvelope(val id: String, val version: Int, val expires_at: Long, val ciphertext: String)

@Serializable
data class PortableSnapshot(val created_at: Long, val settings: PortablePreferences)

@Serializable
data class PortablePreferences(
    val appearance: String? = null,
    val favorites: List<String>? = null,
    val models: Map<String, String>? = null,
) {
    fun checked(): PortablePreferences {
        require(appearance != null || favorites != null || models != null)
        require(appearance == null || appearance in setOf("system", "light", "dark"))
        favorites?.let { ids -> require(ids.size <= 100 && ids.distinct() == ids && desktopIds.containsAll(ids)) }
        require(models.orEmpty().all { (task, alias) -> sharedModels[alias]?.tasks?.contains(task) == true })
        return this
    }

    // An explicit preview accepts hints only. Never enable mods or change provider permissions here.
    fun merge(current: ModsConfig): ModsConfig {
        checked()
        val additions = favorites.orEmpty().mapNotNull { name ->
            ModId.entries.firstOrNull { it.id == name }?.id ?: when (name) {
                "screenshot-tools" -> ModId.CLIPBOARD.id
                else -> null
            }
        }
        return current.copy(
            appearance = appearance ?: current.appearance,
            favoriteModIds = current.favoriteModIds + additions,
            modelPreferences = current.modelPreferences + models.orEmpty(),
        ).checked()
    }
}

private fun mac(key: ByteArray, message: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(message)
}

private fun derive(key: String, identifier: String, info: String): ByteArray {
    val salt = canonicalId(identifier).run { ByteBuffer.allocate(16).putLong(mostSignificantBits).putLong(leastSignificantBits).array() }
    return mac(mac(salt, unb64(key).also { require(it.size == 32) }), info.encodeToByteArray() + byteArrayOf(1))
}

fun ScopedInvitation.verify(secret: String, now: Long) {
    require(version == 2 && routes.size in 1..2 && allow.isNotEmpty() && allow == allow.distinct().sorted())
    require(availableCapabilities.containsAll(allow))
    require(routes.distinctBy { it.kind }.size == routes.size && routes.distinctBy { it.pair_id }.size == routes.size)
    val proofKey = derive(secret, device_id, "mods/routes/v1")
    for (route in routes) {
        require(route.kind in setOf("direct", "relay") && unb64(route.token).size == 32)
        canonicalId(route.pair_id)
        require(route.expires_at in (now + 1)..(now + 420))
        val message = listOf(device_id, allow.joinToString(","), route.kind, route.url, route.pair_id,
            route.token, route.expires_at.toString()).joinToString("\n")
        require(MessageDigest.isEqual(mac(proofKey, message.encodeToByteArray()), unb64(route.proof))) { "Invalid route proof" }
    }
}

private fun PreferenceEnvelope.readPayload(secret: String, deviceId: String, now: Long, purpose: String): String {
    canonicalId(deviceId)
    require(version == 1 && expires_at in (now + 1)..(now + 86400) && ciphertext.length <= 87382)
    val key = derive(secret, id, "$purpose/payload")
    val plain = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, ByteArray(12)))
        updateAAD("$purpose\n$deviceId\n$id\n$expires_at".encodeToByteArray())
        doFinal(unb64(ciphertext))
    }
    return plain.decodeToString(throwOnInvalidSequence = true)
}

fun PreferenceEnvelope.openRoutines(secret: String, deviceId: String, now: Long) =
    readPayload(secret, deviceId, now, "mods/routines/v1")

fun PreferenceEnvelope.open(secret: String, deviceId: String, now: Long): PortableSnapshot {
    return Json.decodeFromString<PortableSnapshot>(readPayload(secret, deviceId, now, "mods/preferences/v1")).also {
        require(it.created_at in (expires_at - 86400)..minOf(expires_at, now + 120))
        it.settings.checked()
    }
}

@Serializable
enum class RoutePreference(val label: String) {
    AUTO("Direct, then relay"), DIRECT("Direct only"), RELAY("Relay only"),
}

fun routeOrder(preference: RoutePreference, routes: Set<Boolean>, committed: String?, primary: Boolean): List<Boolean> {
    // Persist the route before starting the commit. A status lookup must never try another route.
    if (committed != null) {
        val relay = when (committed) {
            "relay" -> true
            "direct" -> false
            "original" -> primary
            else -> error("Unknown delivery route")
        }
        require(relay in routes)
        return listOf(relay)
    }
    return listOf(false, true).filter { it in routes && when (preference) {
        RoutePreference.AUTO -> true
        RoutePreference.DIRECT -> !it
        RoutePreference.RELAY -> it
    } }
}
