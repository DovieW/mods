package com.doview.androidmods.dictation

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ImageCyclesTest {
    @Test fun recentComparesClipboardAndCaptureTimeEvenWhenMediaArrivesLate() {
        val media = listOf("camera" to captureTime(25_000, 61), "screenshot" to captureTime(0, 60))
        assertEquals(listOf("screenshot", "camera", "clipboard"), recentOrder(media, "clipboard" to 15_000L))
        assertEquals(listOf("clipboard", "screenshot", "camera"), recentOrder(media, "clipboard" to 61_000L))
        assertEquals(listOf("screenshot", "camera"), recentOrder(media, null))
        assertEquals("screenshot", recentOrder(media, "clipboard" to 60_000L).first())
    }

    @Test fun explicitMediaSourcesDoNotAcquireClipboardFocus() {
        assertEquals(false, DockImageSource.SCREENSHOTS.usesClipboard)
        assertEquals(false, DockImageSource.CAMERA.usesClipboard)
        assertEquals(true, DockImageSource.RECENT.usesClipboard)
        assertEquals(true, DockImageSource.CLIPBOARD_ONLY.usesClipboard)
        assertEquals(true, DockImageSource.CLIPBOARD.usesClipboard)
    }

    @Test fun switchingSourcesAndCollapsingPreservesBothCursors() {
        val state = ImageCycles<String>()
        val sources = DockImageSource.builtIns
        assertEquals(DockImageSource.RECENT, state.mainSource("continue", sources))
        state.remember("camera", listOf("a", "b", "c"))
        state.remember("clipboard", listOf("x", "y"))
        state.pasted("camera")
        state.pasted("clipboard")
        state.remember("camera", listOf("changed"))
        assertEquals("b", state.items("camera")!![state.position("camera")!!])
        assertEquals(DockImageSource.CLIPBOARD, state.mainSource("continue", sources))
        assertEquals(DockImageSource.CAMERA, state.mainSource("camera", sources))
        state.pasted("clipboard")
        assertEquals(0, state.position("clipboard"))
        assertEquals(1, state.position("camera"))
        assertNull(state.position("recent"))
        assertEquals(DockImageSource.RECENT, state.mainSource("missing-folder", sources))
    }
}
