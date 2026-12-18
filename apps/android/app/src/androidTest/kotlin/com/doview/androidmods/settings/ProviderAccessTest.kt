package com.doview.androidmods.settings

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProviderAccessTest {
    @Test fun encryptedCredentialsRemainLocalAndGrantsFollowTheEndpoint() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "test-" + UUID.randomUUID()
        val store = ProviderStore(context, name)
        val secret = "fixture-" + UUID.randomUUID()
        val first = ProviderConfig(ProviderConfig.OPENAI_ENDPOINT, "test", secret)
        val prefs = context.getSharedPreferences(name, 0)
        try {
            store.save(first)
            assertFalse(prefs.all.toString().contains(secret))
            assertEquals(first, store.authorized(ProviderUse.DICTATION))
            assertFalse(store.authorized(ProviderUse.OCR).ready)
            store.allow(ProviderUse.OCR, true)
            assertEquals(first, ProviderStore(context, name).authorized(ProviderUse.OCR))
            assertFalse(store.authorized(ProviderUse.ACTIONS).ready)
            store.allow(ProviderUse.OCR, false)
            assertFalse(store.authorized(ProviderUse.OCR).ready)
            check(prefs.edit().remove("uses-v1").commit())
            assertEquals(first, store.authorized(ProviderUse.OCR))
            assertEquals(ProviderUse.legacy, store.grants())
            assertFalse(store.authorized(ProviderUse.NOTIFICATIONS).ready)
            store.allow(ProviderUse.NOTIFICATIONS, true)
            assertEquals(first, store.authorized(ProviderUse.NOTIFICATIONS))
            store.save(first.copy(endpoint = "https://another.example"))
            assertEquals(setOf(ProviderUse.DICTATION), store.grants())
            assertFalse(store.authorized(ProviderUse.DICTATION, first).ready)
        } finally {
            context.deleteSharedPreferences(name)
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry("android-mods-$name-v1")
        }
    }
}
