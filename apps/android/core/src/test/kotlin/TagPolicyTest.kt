package com.doview.androidmods.core

import kotlin.test.*
import kotlinx.serialization.json.Json

class TagPolicyTest {
    private val key = TagPolicy.token(TagPolicy.newToken())!!
    private val link = LinkedTag(key, "Case", RunTarget("listen"))

    @Test fun identifierIsOpaqueAndCannotBeUsedAsACommand() {
        assertEquals(70, key.length)
        assertNotEquals(key, TagPolicy.token(TagPolicy.newToken()))
        assertNull(TagPolicy.token("system.open-settings".toByteArray()))
        assertNull(TagPolicy.uid(ByteArray(4)))
        val a = TagPolicy.uid(byteArrayOf(1, 2, 3, 4))
        val b = TagPolicy.uid(byteArrayOf(1, 2, 3, 5))
        assertEquals(a, TagPolicy.link(a, a))
        assertFails { TagPolicy.link(a, b) }
        assertFails { TagPolicy.link(key, key) }
        assertFails { TagPolicy.link(null, null) }
    }

    @Test fun overlappingScansAndDisabledLinksAreIgnored() {
        fun decide(value: LinkedTag?, enabled: Boolean = true, unlocked: Boolean = true,
                   busy: Boolean = false, age: Long? = null) = TagPolicy.decide(value, enabled, unlocked, busy, age)
        assertEquals("disabled", decide(null))
        assertEquals("disabled", decide(link, enabled = false))
        assertEquals("disabled", decide(link.copy(enabled = false)))
        assertEquals("locked", decide(link, unlocked = false))
        assertEquals("busy", decide(link, busy = true))
        assertEquals("preview", decide(link))
        val auto = link.copy(immediate = true)
        assertEquals("cooldown", decide(auto, age = 4999))
        assertEquals("run", decide(auto, age = 5000))
        assertEquals("run", decide(auto.copy(cooldown = 0), age = 0))
        assertFails { auto.copy(cooldown = -1) }
    }

    @Test fun portablePreferencesExcludeTagIdentities() {
        val config = ModsConfig.decode("""{"schemaVersion":1}""")
        assertFalse(config.enabled(ModId.NFC_ACTIONS))
        assertTrue(config.enabled(ModId.ROUTINES))
        val exported = Json.encodeToString(config.setEnabled(ModId.NFC_ACTIONS, true))
        assertFalse("bindings" in exported || key in exported)
        assertTrue(ModsConfig.decode(exported).nfcActionsEnabled)
    }
}
