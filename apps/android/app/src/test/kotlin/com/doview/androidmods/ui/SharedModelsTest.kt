package com.doview.androidmods.ui

import com.doview.androidmods.core.*
import kotlin.test.*

class SharedModelsTest {
    private val original = ModsConfig().copy(dictation = DictationSettings(language = "fr"))

    @Test fun choicesStayInsideTheSelectedFeature() {
        val updated = modelTarget("fast", "groq-oss-20b", null)!!.apply(original)
        assertEquals(ActionResolverProvider.GROQ, updated.instantActions.resolver.provider)
        assertEquals(original.ocr, updated.ocr)
        assertEquals(original.dictation, updated.dictation)
        val image = modelTarget("ocr", "luna", null)!!.apply(updated)
        assertEquals(updated.instantActions, image.instantActions)
        assertEquals("gpt-6-luna", image.ocr.resolver?.model)
        val file = modelTarget("transcription", "groq-turbo", null)!!.apply(image)
        assertEquals("fr", file.dictation.language)
        assertEquals(DictationSettings.GROQ_FILE_MODEL, file.dictation.fileModelId)
        assertNull(modelTarget("transcription", "gpt-4o-mini-transcribe", "a-different-model"))
        assertNull(modelTarget("fast", "groq-turbo", null))
        assertNull(modelTarget("ocr", "together-qwen", null))
    }
}
