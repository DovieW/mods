package com.doview.androidmods.benchmark

import android.content.ComponentName
import android.content.Intent
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class StartupBenchmark {
    @get:Rule val benchmark = MacrobenchmarkRule()
    @get:Rule val profile = BaselineProfileRule()

    @Test fun coldStartup() = benchmark.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(StartupTimingMetric()),
        compilationMode = CompilationMode.Partial(),
        startupMode = StartupMode.COLD,
        iterations = 15,
        setupBlock = {
            device.wakeUp()
            device.executeShellCommand("wm dismiss-keyguard")
            pressHome()
        },
    ) {
        startActivityAndWait(Intent(Intent.ACTION_APPLICATION_PREFERENCES).setComponent(ComponentName(PACKAGE, ACTIVITY)))
        check(device.wait(Until.hasObject(By.text("Search mods")), 5_000))
    }

    @Test fun openNotificationManager() = benchmark.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(StartupTimingMetric()),
        compilationMode = CompilationMode.None(),
        startupMode = StartupMode.COLD,
        iterations = 5,
        setupBlock = {
            device.wakeUp()
            device.executeShellCommand("wm dismiss-keyguard")
            pressHome()
        },
    ) {
        startActivityAndWait(Intent(Intent.ACTION_APPLICATION_PREFERENCES).setComponent(ComponentName(PACKAGE, ACTIVITY))
            .putExtra("screen", "notification-manager"))
        check(device.wait(Until.hasObject(By.text("Overview")), 5_000))
    }

    @Test fun openRoutines() = benchmark.measureRepeated(
        packageName = PACKAGE,
        metrics = listOf(StartupTimingMetric()),
        compilationMode = CompilationMode.None(),
        startupMode = StartupMode.COLD,
        iterations = 5,
        setupBlock = {
            device.wakeUp()
            device.executeShellCommand("wm dismiss-keyguard")
            pressHome()
        },
    ) {
        startActivityAndWait(Intent(Intent.ACTION_APPLICATION_PREFERENCES).setComponent(ComponentName(PACKAGE, ACTIVITY))
            .putExtra("screen", "routines"))
        check(device.wait(Until.hasObject(By.text("Connect my earbuds")), 5_000))
    }

    @Test fun generateStartupProfile() = profile.collect(
        packageName = PACKAGE,
        includeInStartupProfile = true,
    ) {
        pressHome()
        startActivityAndWait(Intent(Intent.ACTION_APPLICATION_PREFERENCES).setComponent(ComponentName(PACKAGE, ACTIVITY)))
        check(device.wait(Until.hasObject(By.text("Search mods")), 5_000))
    }

    private companion object {
        const val ACTIVITY = "dev.patrickgold.florisboard.app.FlorisAppActivity"
        const val PACKAGE = "com.doview.dictation.bench"
    }
}
