package com.doview.androidmods.quickactions

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class VoiceNoteFormatTest {
    @Test
    fun identifiesOggAndDoesNotTrustAFileNameOrMimeType() {
        assertEquals("ogg", audioExtension("OggS".encodeToByteArray()))
        assertEquals("m4a", audioExtension("0000ftyp".encodeToByteArray()))
        assertEquals("wav", audioExtension("RIFF0000WAVE".encodeToByteArray()))
        assertNull(audioExtension("%PDF-123".encodeToByteArray()))
        assertNull(audioExtension(byteArrayOf(0xff.toByte())))
    }
}
