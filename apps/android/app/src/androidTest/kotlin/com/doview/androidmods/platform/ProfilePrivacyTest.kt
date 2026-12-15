package com.doview.androidmods.platform

import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfilePrivacyTest {
    @Test fun secureFolderEntryBlocksBeforeProfileStartsAndMissingEventsDoNotReopenIt() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val privacy = ProfilePrivacy(context.getSystemService(UserManager::class.java))
        val baseline = privacy.allowed()
        privacy.onWindowPackage("com.samsung.knox.securefolder")
        assertFalse(privacy.allowed())
        privacy.onWindowPackage(null)
        assertFalse(privacy.allowed())
        privacy.onWindowPackage("com.samsung.android.knox.containeragent")
        assertFalse(privacy.allowed())
        privacy.onWindowPackage(context.packageName)
        // A personal package name alone cannot override the profile check.
        assertEquals(baseline, privacy.allowed())
    }
}
