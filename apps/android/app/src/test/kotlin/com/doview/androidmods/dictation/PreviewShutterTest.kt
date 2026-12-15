package com.doview.androidmods.dictation

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviewShutterTest {
    @Test
    fun flashAppliesToOneShotOnly() = runBlocking {
        val preview = PreviewShutter()
        assertFalse(preview.flash)
        preview.toggleFlash()
        assertTrue(preview.press())
        assertFalse(preview.press())
        assertTrue(preview.awaitFlash(true))
        val reopened = PreviewShutter()
        reopened.press()
        assertFalse(reopened.awaitFlash(true))
    }

    @Test
    fun toggleOffAndMissingFlashBothPreventFlash() = runBlocking {
        val preview = PreviewShutter()
        preview.toggleFlash()
        preview.toggleFlash()
        preview.press()
        assertFalse(preview.awaitFlash(true))
        val unsupported = PreviewShutter()
        unsupported.toggleFlash()
        unsupported.press()
        assertFalse(unsupported.awaitFlash(false))
    }
}
