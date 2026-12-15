package com.doview.androidmods.keyboard

import android.text.InputType.*
import android.view.inputmethod.EditorInfo.*
import kotlin.test.*

class KeyboardLayoutTest {
    @Test fun privateEditorsNeverOfferTools() {
        for (type in listOf(TYPE_NULL, TYPE_CLASS_NUMBER or TYPE_NUMBER_VARIATION_PASSWORD,
            TYPE_CLASS_TEXT or TYPE_TEXT_VARIATION_PASSWORD, TYPE_CLASS_TEXT or TYPE_TEXT_VARIATION_WEB_PASSWORD,
            TYPE_CLASS_TEXT or TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)) {
            val editor = KeyboardLayout(type, IME_ACTION_GO)
            assertTrue(editor.sensitive)
            assertEquals(0, editor.capMode)
        }
        assertTrue(KeyboardLayout(TYPE_CLASS_TEXT, IME_FLAG_NO_PERSONALIZED_LEARNING).sensitive)
        assertFalse(KeyboardLayout(TYPE_CLASS_TEXT, IME_ACTION_DONE).sensitive)
    }

    @Test fun enterAndCapitalizationRespectTheEditor() {
        val chat = KeyboardLayout(TYPE_CLASS_TEXT or TYPE_TEXT_FLAG_CAP_SENTENCES, IME_ACTION_SEND)
        assertEquals(TYPE_TEXT_FLAG_CAP_SENTENCES, chat.capMode)
        assertEquals("Send", chat.enter)
        assertEquals("↵", KeyboardLayout(TYPE_CLASS_TEXT, IME_ACTION_SEND or IME_FLAG_NO_ENTER_ACTION).enter)
        val email = KeyboardLayout(TYPE_CLASS_TEXT or TYPE_TEXT_VARIATION_EMAIL_ADDRESS or TYPE_TEXT_FLAG_CAP_WORDS, IME_ACTION_NEXT)
        assertTrue(email.email)
        assertEquals(0, email.capMode)
        assertEquals("Next", email.enter)
        assertTrue(KeyboardLayout(TYPE_CLASS_TEXT or TYPE_TEXT_VARIATION_URI, IME_ACTION_GO).url)
    }

    @Test fun padOnlyAddsRequestedSymbols() {
        assertEquals(Layer.PAD, KeyboardLayout(TYPE_CLASS_PHONE, 0).initial)
        assertEquals(listOf("+","*","#"), KeyboardLayout(TYPE_CLASS_PHONE, 0).padSymbols)
        assertTrue(KeyboardLayout(TYPE_CLASS_NUMBER, 0).padSymbols.isEmpty())
        val number = KeyboardLayout(TYPE_CLASS_NUMBER or TYPE_NUMBER_FLAG_SIGNED or TYPE_NUMBER_FLAG_DECIMAL, 0)
        assertEquals(listOf("-","."), number.padSymbols)
    }
}
