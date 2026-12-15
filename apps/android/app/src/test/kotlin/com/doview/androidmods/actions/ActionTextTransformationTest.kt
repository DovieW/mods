package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.core.OcrSettings
import com.doview.androidmods.settings.ProviderConfig
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

class ActionTextTransformationTest {
    @Test
    fun cleanupUsesTheConfiguredResolverAndSendsOnlyTheTranscript() = runBlocking {
        val connection = ActionResolverConnection.openAi("test")
        val fake = ActionApi { url, _, body, _ ->
            assertTrue(url.endsWith("/responses"))
            assertTrue(body.toString().contains("\"input\":\"raw transcript\""))
            assertFalse(body.toString().contains("input_image"))
            Json.parseToJsonElement("""
                {"status":"completed","output":[{"content":[{"type":"output_text","text":"{\"kind\":\"run\",\"action\":\"transform_text\",\"content\":\"Clean transcript.\"}"}]}]}
            """.trimIndent()).jsonObject
        }
        assertEquals("Clean transcript.",
            ActionCloud.textTransformation(connection, "raw transcript", "Normalize punctuation.", api = fake))
    }

    @Test
    fun selectedImageUsesChatCompletionsImageInputAndAllowsEmptyOcr() = runBlocking {
        val config = ProviderConfig("https://example.test/v1", "vision-model", "")
        val connection = ActionResolverConnection(config, ActionResolverTier.PROJECT, chatCompletions = true)
        val fake = ActionApi { url, _, body, _ ->
            assertEquals("https://example.test/v1/chat/completions", url)
            assertTrue(body.toString().contains("\"image_url\":{\"url\":\"data:image/jpeg;base64,AA==\",\"detail\":\"high\"}"))
            Json.parseToJsonElement("""
                {"choices":[{"finish_reason":"stop","message":{"content":"{\"kind\":\"run\",\"action\":\"transform_text\",\"content\":\"\"}"}}]}
            """.trimIndent()).jsonObject
        }
        assertEquals("", ActionCloud.textTransformation(connection, "Read this.", "Transcribe English.",
            image = ActionImage("data:image/jpeg;base64,AA=="), api = fake))
    }

    @Test
    fun ocrUsesTheChosenModelTierReasoningAndOnlyTheOriginAppsPrompt() = runBlocking {
        val connection = ActionResolverConnection(
            ProviderConfig("https://example.test/v1", "configured-vision", "test"),
            ActionResolverTier.STANDARD, reasoningEffort = "low", useActionReasoningDefault = false,
        )
        val settings = OcrSettings(appPrompts = mapOf("example.editor" to "Keep row labels.", "example.mail" to "Skip signatures."))
        val fake = ActionApi { url, _, body, _ ->
            assertEquals("https://example.test/v1/responses", url)
            assertTrue(body.toString().contains("\"model\":\"configured-vision\""))
            assertTrue(body.toString().contains("\"service_tier\":\"default\""))
            assertTrue(body.toString().contains("\"reasoning\":{\"effort\":\"low\"}"))
            assertTrue(body.toString().contains("Keep row labels."))
            assertFalse(body.toString().contains("Skip signatures."))
            assertTrue(body.toString().contains("input_image"))
            Json.parseToJsonElement("""
                {"status":"completed","output":[{"content":[{"type":"output_text","text":"{\"kind\":\"run\",\"action\":\"transform_text\",\"content\":\"Read text.\"}"}]}]}
            """.trimIndent()).jsonObject
        }
        assertEquals("Read text.", ActionCloud.textTransformation(connection, "Read this.",
            settings.instructions("example.editor"), image = ActionImage("data:image/jpeg;base64,AA=="), api = fake))
    }
}
