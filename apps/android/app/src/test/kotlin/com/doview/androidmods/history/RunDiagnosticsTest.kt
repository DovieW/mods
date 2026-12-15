package com.doview.androidmods.history

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

class RunDiagnosticsTest {
    private val entry = DictationRunEntry("sample", 100, 200, AUTO_SEND_FAILED, "example.messages",
        Json.encodeToString(listOf(
            DictationRunStep(1, "Delivery started", "Auto Send on"),
            DictationRunStep(2, "Transcription failed", "private provider error"),
            DictationRunStep(3, "Opening speech", speech = ActionSpeechSnapshot("private transcript", "audio")),
            DictationRunStep(4, AUTO_SEND_FAILED, "The draft stayed in the composer after Send"),
        )))

    @Test fun exportsDeliveryEventsWithoutSpeechOrProviderErrors() {
        val files = bundle(null)
        assertEquals(setOf("run.json"), files.keys)
        val report = files.getValue("run.json").decodeToString()
        assertTrue("Auto Send on" in report)
        assertTrue("The draft stayed in the composer" in report)
        assertTrue("example.messages" in report)
        assertFalse("private provider error" in report)
        assertFalse("private transcript" in report)
    }

    @Test fun attachesOnlyTheSelectedScreenshot() {
        val screenshot = byteArrayOf(1, 2, 3)
        assertContentEquals(screenshot, bundle(screenshot).getValue("failure.jpg"))
    }

    private fun bundle(screenshot: ByteArray?): Map<String, ByteArray> {
        val output = ByteArrayOutputStream()
        writeRunDiagnostics(output, entry, 165, screenshot)
        return ZipInputStream(ByteArrayInputStream(output.toByteArray())).use { zip ->
            buildMap {
                while (true) {
                    val item = zip.nextEntry ?: break
                    put(item.name, zip.readBytes())
                }
            }
        }
    }
}
