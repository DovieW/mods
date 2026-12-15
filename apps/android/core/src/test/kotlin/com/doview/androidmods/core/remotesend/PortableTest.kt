package com.doview.androidmods.core.remotesend

import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.androidCapabilities
import com.doview.androidmods.core.findMods
import com.doview.androidmods.core.toggleFavorite
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

class PortableTest {
    private val fixture = Json.parseToJsonElement(File(System.getProperty("mods.portableVector")).readText()).jsonObject
    private val device = fixture.getValue("device_id").jsonPrimitive.content
    private val now = fixture.getValue("clock").jsonPrimitive.long
    private val key = b64(ByteArray(32) { it.toByte() })
    private val envelope = Json.decodeFromJsonElement<PreferenceEnvelope>(fixture.getValue("envelope"))

    @Test fun recognizesTheSharedEncryptedTestVector() {
        val selected = envelope.open(key, device, now)
        assertEquals(Json.decodeFromJsonElement<PortablePreferences>(fixture.getValue("preferences")), selected.settings)
        assertFails { envelope.copy(expires_at = now + 300).open(key, device, now) }
        assertFails { envelope.open(key, device, now + 86400) }
        assertFails { envelope.open(key, envelope.id, now) }
        assertFails { PortablePreferences(models = mapOf("general" to "custom")).checked() }
        assertFails { PortablePreferences(favorites = listOf("secret")).checked() }
    }

    @Test fun proveIdentityWithoutNamesOrAddresses() {
        val body = fixture.getValue("route").jsonObject + ("token" to JsonPrimitive(b64(ByteArray(32) { (31 - it).toByte() })))
        val route = Json.decodeFromJsonElement<SignedRoute>(kotlinx.serialization.json.JsonObject(body))
        val invitation = ScopedInvitation(2, device, Json.decodeFromJsonElement(fixture.getValue("allow")), listOf(route))
        invitation.verify(key, now)
        assertFails { invitation.copy(allow = listOf("paste")).verify(key, now) }
        assertFails { invitation.copy(routes = listOf(route.copy(url = "https://another.example"))).verify(key, now) }
        assertFails { invitation.verify(key, now + 400) }
        assertFails { invitation.verify(b64(ByteArray(32)), now) }
    }

    @Test fun noFallbackPastTheCommitBoundary() {
        val both = setOf(true, false)
        assertEquals(listOf(false, true), routeOrder(RoutePreference.AUTO, both, null, true))
        assertEquals(listOf(true), routeOrder(RoutePreference.RELAY, both, null, false))
        assertEquals(listOf(false), routeOrder(RoutePreference.AUTO, both, "direct", true))
        assertEquals(listOf(true), routeOrder(RoutePreference.DIRECT, both, "relay", false))
        assertFails { routeOrder(RoutePreference.AUTO, setOf(true), "direct", false) }
    }

    @Test fun catalogAndPortableMigrationKeepModStateAndOverrides() {
        assertEquals(ModId.entries.toSet(), androidCapabilities.keys)
        val before = ModsConfig.decode("""{"schemaVersion":1,"rotationEnabled":true}""").toggleFavorite(ModId.RECOVERY)
        val after = envelope.open(key, device, now).settings.merge(before)
        assertEquals("dark", after.appearance)
        assertTrue(ModId.CLIPBOARD.id in after.favoriteModIds && ModId.RECOVERY.id in after.favoriteModIds)
        assertEquals("gpt-5-nano", after.modelPreferences["fast"])
        assertEquals(before.instantActions, after.instantActions)
        assertEquals(before.ocr, after.ocr)
        assertFalse(after.remoteSendEnabled)
        assertTrue(after.rotationEnabled)
        assertEquals(listOf(ModId.REMOTE_SEND), findMods(after, "relay trust", favoritesOnly = true))
        assertEquals(after, ModsConfig.decode(ModsConfig.json.encodeToString(after)))
    }
}
