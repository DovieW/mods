package com.doview.androidmods.dictation

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PhotoPickerDestinationTest {
    private val ownApp = "com.doview.dictation.debug"
    private val chat = "com.openai.chatgpt"

    @Test fun photoPickerRequiresAnExplicitNewDestination() {
        assertTrue(isAndroidPhotoPicker("com.google.android.photopicker"))
        assertTrue(isAndroidPhotoPicker("com.android.photopicker"))
        assertFalse(isAndroidPhotoPicker(chat))
        assertFalse(isAndroidPhotoPicker(null))
        for (unavailable in listOf("com.google.android.photopicker", "com.android.photopicker", ownApp, null)) {
            assertFalse(canAcceptPickerDraft(unavailable, ownApp, locked = false, password = false))
        }
    }

    @Test fun userCanChooseAnUnlockedChat() {
        assertTrue(canAcceptPickerDraft(chat, ownApp, locked = false, password = false))
        assertFalse(canAcceptPickerDraft(chat, ownApp, locked = true, password = false))
        assertFalse(canAcceptPickerDraft(chat, ownApp, locked = false, password = true))
    }
}
