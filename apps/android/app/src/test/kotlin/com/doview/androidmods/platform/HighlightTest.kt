package com.doview.androidmods.platform

import kotlin.test.*

class HighlightTest {
    @Test fun exactRangeOnly() {
        val draft = "hi 🌻 hi!"
        val highlight = requireNotNull(Highlight.capture(draft, 8, 6))
        assertEquals("hi", highlight.text)
        assertEquals("hi 🌻 hello!", highlight.replaced("hello"))
        assertTrue(highlight.matches(draft, 6, 8))
        assertFalse(highlight.matches(draft, 0, 2))
        assertFalse(highlight.matches("Hi 🌻 hi!", 6, 8))
        assertFalse(highlight.matches(draft, 6, 6))
    }

    @Test fun missingOrStaleOffsets() {
        assertNull(Highlight.capture("text", 2, 2))
        assertNull(Highlight.capture("text", -1, 2))
        assertNull(Highlight.capture("text", 2, 5))
    }
}
