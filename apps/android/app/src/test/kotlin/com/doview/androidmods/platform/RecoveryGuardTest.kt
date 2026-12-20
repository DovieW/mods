package com.doview.androidmods.platform

import dev.patrickgold.florisboard.mods.recovery.startAndReturn
import kotlin.test.*

class RecoveryGuardTest {
    @Test fun waitsForEveryCameraIncludingCamerasInOtherApps() {
        val state = CameraAvailability()
        state.waitFor(arrayOf("front", "rear"))
        state.available("front")
        assertTrue(state.inUse)
        state.available("rear")
        assertFalse(state.inUse)
        state.busy("front")
        state.busy("rear")
        state.available("front")
        assertTrue(state.inUse)
        state.reset()
        assertFalse(state.inUse)
    }

    @Test fun protectsCameraPreviewBetweenRecordingsAndSystemPrompts() {
        for (pkg in listOf("com.sec.android.app.camera", "com.google.android.GoogleCamera",
            "com.android.camera2", "com.sec.android.app.voicenote", "com.android.systemui",
            "com.android.permissioncontroller", "com.google.android.permissioncontroller",
            "com.samsung.android.incallui", "")) assertTrue(protectedRecoveryApp(pkg), pkg)
        assertFalse(protectedRecoveryApp("md.obsidian"))
        assertFalse(protectedRecoveryApp("moe.shizuku.privileged.api"))
    }

    @Test fun yieldsSynchronouslyOnlyAfterSuccessfulPressOnPrivateTask() {
        val steps = mutableListOf<String>()
        assertTrue(startAndReturn({ steps.add("Start"); true }, { steps.add("Background") }))
        steps.add("Probe")
        assertEquals(listOf("Start", "Background", "Probe"), steps)
        assertFalse(startAndReturn({ false }, { fail("No click") }))
        assertTrue(startAndReturn({ true }, null))
    }
}
