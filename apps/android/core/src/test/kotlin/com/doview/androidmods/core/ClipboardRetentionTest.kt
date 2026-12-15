package com.doview.androidmods.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.encodeToString

class ClipboardRetentionTest {
    @Test
    fun missingSettingsApplyForeverExceptForRecognizedCredentials() {
        val policy = ModsConfig.decode("{}").clipboardRetention
        assertNull(policy.deadline(1_000, null, credential = false))
        assertEquals(301_000L, policy.deadline(1_000, null, credential = true))
    }

    @Test
    fun shortestRetentionWinsAcrossGlobalAppAndCredentialRules() {
        val policy = ClipboardRetention(seconds = 600, credentialSeconds = 120, appSeconds = mapOf("example" to 90))
        assertEquals(91_000L, policy.deadline(1_000, "example", credential = true))
        assertEquals(121_000L, policy.deadline(1_000, null, credential = true))
        assertEquals(601_000L, policy.deadline(1_000, "unknown", credential = false))
        assertEquals(1_000L, policy.copy(credentialSeconds = 0).deadline(1_000, null, credential = true))
    }

    @Test
    fun settingsRoundTripWithoutClipboardPayloads() {
        val config = ModsConfig(
            clipboardRetention = ClipboardRetention(seconds = 60, appSeconds = mapOf("example" to 0)),
            ocr = OcrSettings(ActionResolverSettings(), reasoning = "low", appPrompts = mapOf("example" to "Keep line breaks")),
        )
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(config))
        assertEquals(config.clipboardRetention, restored.clipboardRetention)
        assertEquals(config.ocr, restored.ocr)
    }
}
