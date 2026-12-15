package com.doview.androidmods.core

import kotlin.test.*

class CatalogProfilesTest {
    @Test fun enabledAndDisabledPartitionSearchAndFollowToggles() {
        val config = ModsConfig(remoteSendEnabled = false).toggleFavorite(ModId.REMOTE_SEND)
        for (query in listOf("", "trust folders")) {
            val all = findMods(config, query)
            assertEquals(all.filter(config::enabled), findMods(config, query, ModFilter.ENABLED))
            assertEquals(all.filterNot(config::enabled), findMods(config, query, ModFilter.DISABLED))
        }
        val enabled = config.copy(remoteSendEnabled = true)
        assertEquals(listOf(ModId.REMOTE_SEND), findMods(enabled, "trust folders", ModFilter.ENABLED))
        assertTrue(findMods(enabled, "trust folders", ModFilter.DISABLED).isEmpty())
    }

    @Test fun oldFilesStillLoadAndFullTextMatchesCategories() {
        val config = ModsConfig.decode("""{"dictation":{"language":"fr","enabled":false},"remoteSendEnabled":true}""")
        assertTrue(config.favoriteModIds.isEmpty())
        assertEquals("system", config.appearance)
        assertEquals(listOf(ModId.REMOTE_SEND), findMods(config, "trust folders"))
        assertEquals("fr", config.dictation.language)
        assertEquals(ModId.entries.toSet(), androidCapabilities.keys)
    }

    @Test fun switchingAProfileDoesNotEnableAnythingOrInstallProviders() {
        val initial = ModsConfig().toggleFavorite(ModId.REMOTE_SEND)
            .copy(appearance = "light", modelPreferences = mapOf("fast" to "groq-oss-20b")).saveProfile("Offline")
        val edited = initial.toggleFavorite(ModId.REMOTE_SEND).copy(remoteSendEnabled = true, appearance = "dark")
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(edited))
        val result = restored.catalogProfiles.getValue("Offline").restore(restored).checked()
        assertEquals(initial.copy(remoteSendEnabled = true), result)
        assertEquals(listOf(ModId.REMOTE_SEND), findMods(result, "", favoritesOnly = true))
        assertFails { result.saveProfile("Offline") }
        assertFails { result.copy(modelPreferences = mapOf("ocr" to "groq-oss-20b")).checked() }
    }
}
