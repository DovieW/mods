package com.doview.androidmods.obsidian

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VaultSearchTest {
    @Test
    fun spokenSearchFindsThePassageAcrossVaults() {
        val query = VaultQuery("Find where I wrote about Android Auto disconnecting")
        val hit = assertNotNull(query.match("Travel", "Car/USB.md",
            "Changed a setting.\nAndroid Auto kept disconnecting at the bridge.\nReplaced the cable.", titleOnly = false))
        assertEquals("Android Auto kept disconnecting at the bridge.", hit.snippet)
        assertNull(query.match("Home", "Books.md", "The library closes early.", titleOnly = false))
    }

    @Test
    fun destinationCanBeSpokenIncludingAVaultName() {
        val query = VaultQuery("File this in the Général vault, Android Auto note")
        val specified = assertNotNull(query.match("Général", "Phone/Android Auto.md", "", titleOnly = true))
        val other = assertNotNull(query.match("Personal", "Projects/Android Auto.md", "", titleOnly = true))
        assertTrue(specified.score > other.score)
        assertNull(query.match("Personal", "Phone/Backups.md", "Android Auto", titleOnly = true))
    }

    @Test
    fun captureLinksUseSafeNamesAndPreserveTheSharedText() {
        val name = attachmentName("../photo]#1.png", "Attachment.png")
        assertEquals("_photo__1.png", name)
        assertEquals("\n\nSee this clip\n![[Android Mods Attachments/$name]]\n",
            captureMarkdown("See this clip", listOf("Android Mods Attachments/$name" to true)))
        assertNull(newNoteName("../Archive"))
        assertEquals("Trip plan.md", newNoteName(" Trip plan.md "))
    }
}
