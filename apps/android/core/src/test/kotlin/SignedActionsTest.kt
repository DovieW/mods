package com.doview.actions

import com.doview.androidmods.core.remotesend.*
import java.io.File
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import kotlin.test.*
import kotlinx.serialization.json.*

class SignedActionsTest {
    private val catalog = Catalog(1, emptyList())

    @Test fun desktopEnvelopeCannotBeAcceptedAsSettings() {
        val root = File(System.getProperty("mods.actions"))
        val fixture = Json.parseToJsonElement(root.resolve("tests/signed.json").readText()).jsonObject
        val device = fixture.getValue("device").jsonPrimitive.content
        val pin = fixture.getValue("publisher").jsonPrimitive.content
        val message = Json.decodeFromJsonElement<PreferenceEnvelope>(fixture.getValue("envelope"))
        val key = b64(ByteArray(32) { it.toByte() })
        val raw = message.openRoutines(key, device, 1700000000)
        val specs = Json.decodeFromString<Catalog>(root.resolve("catalog.json").readText())
        assertEquals(9L, verifyBundle(raw, "android", specs, pin, 8).data.revision)
        assertFails { message.open(key, device, 1700000000) }
        assertFails { message.openRoutines(key, device, message.expires_at) }
        assertFails { message.openRoutines(key, message.id, 1700000000) }
    }

    @Test fun pinAndRevisionAreIndependentOfDelivery() {
        val key = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        fun encode(data: ByteArray) = Base64.getEncoder().encodeToString(data)
        val bytes = Json.encodeToString(Revision(1, "android", 17, JsonArray(emptyList()))).toByteArray()
        val signature = Signature.getInstance("SHA256withRSA").run {
            initSign(key.private); update(bytes); sign()
        }
        val file = SignedBundle(encode(key.public.encoded), encode(bytes), encode(signature))
        fun check(input: SignedBundle = file, platform: String = "android", pin: String? = null, after: Long = 0) =
            verifyBundle(Json.encodeToString(input), platform, catalog, pin, after)
        val first = check()
        assertEquals(17L, check(pin = first.publisher, after = 16).data.revision)
        assertFails { check(pin = "other") }
        assertFails { check(after = 17) }
        assertFails { check(platform = "browser") }
        assertFails { check(file.copy(payload = encode(bytes + 32.toByte()))) }
    }
}
