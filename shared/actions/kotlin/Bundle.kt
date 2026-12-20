package com.doview.actions

import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

/** The pin and revision are device-owned. The caller must confirm the first pin locally. */
@Serializable
data class SignedBundle(val publicKey: String, val payload: String, val signature: String)

@Serializable
data class Revision(val version: Int, val platform: String, val revision: Long, val routines: JsonArray)

data class Verified(val publisher: String, val data: Revision, val encoded: String)

fun verifyBundle(encoded: String, platform: String, catalog: Catalog, pin: String?, after: Long): Verified {
    require(encoded.length <= 384 * 1024)
    val message = Json.decodeFromString<SignedBundle>(encoded)
    val decoder = Base64.getDecoder()
    fun decode(value: String) = decoder.decode(value).also {
        require(Base64.getEncoder().encodeToString(it) == value) { "Invalid base64" }
    }
    val key = decode(message.publicKey)
    require(key.size in 256..1024)
    val rsa = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(key)) as RSAPublicKey
    require(rsa.modulus.bitLength() in 2048..4096)
    val fingerprint = MessageDigest.getInstance("SHA-256").digest(key).joinToString("") { "%02x".format(it) }
    require(pin == null || pin == fingerprint) { "Unknown publisher" }
    val bytes = decode(message.payload)
    require(bytes.size <= 256 * 1024)
    require(Signature.getInstance("SHA256withRSA").run {
        initVerify(rsa)
        update(bytes)
        verify(decode(message.signature))
    }) { "Invalid signature" }
    val raw = Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true)).jsonObject
    val revision = Json.decodeFromJsonElement<Revision>(raw)
    require(raw["version"] == JsonPrimitive(1) && raw["revision"] == JsonPrimitive(revision.revision))
    require(revision.version == 1 && revision.platform == platform)
    require(revision.revision in 1..9_007_199_254_740_991L && revision.revision > after) { "Old revision" }
    Library(platform, catalog, revision.routines)
    return Verified(fingerprint, revision, encoded)
}
