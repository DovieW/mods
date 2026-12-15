package com.doview.androidmods.platform

import android.content.ComponentName
import android.content.pm.ActivityInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.patrickgold.florisboard.mods.recovery.ShizukuRecoveryActivity
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ShizukuRecoveryTaskTest {
    @Test fun recoveryUsesAPrivateRootOutsideRecentsAndTheNormalAppTask() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val component = ComponentName(context, ShizukuRecoveryActivity::class.java)
        val info = context.packageManager.getActivityInfo(component, 0)
        assertFalse(info.exported)
        assertTrue(info.flags and ActivityInfo.FLAG_EXCLUDE_FROM_RECENTS != 0)
        assertTrue(info.taskAffinity.isNullOrEmpty())
    }
}
