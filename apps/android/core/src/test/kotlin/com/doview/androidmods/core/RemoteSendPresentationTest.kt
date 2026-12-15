package com.doview.androidmods.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.encodeToString

class RemoteSendPresentationTest {
    @Test
    fun olderSettingsDefaultToDock() {
        val settings = ModsConfig.decode("""{"remoteSendEnabled":true}""").remoteSendPresentation
        assertEquals(RemoteSendLayout.DOCK, settings.layout)
        assertEquals(listOf(RemoteSendButton.DICTATE, RemoteSendButton.CLIPBOARD, RemoteSendButton.FILES),
            settings.buttons(input = true))
        assertEquals(listOf(RemoteSendButton.COPY, RemoteSendButton.PASTE, RemoteSendButton.SAVE),
            settings.buttons(input = false))
    }

    @Test
    fun savedOrderKeepsEachButtonInItsOwnGroup() {
        val presentation = RemoteSendPresentation(RemoteSendLayout.SHEET,
            listOf(RemoteSendButton.SAVE, RemoteSendButton.FILES, RemoteSendButton.SAVE))
        val encoded = ModsConfig.json.encodeToString(ModsConfig(remoteSendPresentation = presentation))
        val decoded = ModsConfig.decode(encoded).remoteSendPresentation
        assertEquals(RemoteSendLayout.SHEET, decoded.layout)
        assertEquals(listOf(RemoteSendButton.FILES, RemoteSendButton.DICTATE, RemoteSendButton.CLIPBOARD),
            decoded.buttons(input = true))
        assertEquals(listOf(RemoteSendButton.SAVE, RemoteSendButton.COPY, RemoteSendButton.PASTE),
            decoded.buttons(input = false))
    }
}
