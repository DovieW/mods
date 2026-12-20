package com.doview.androidmods.routines

import android.content.Intent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.doview.actions.Routine
import com.doview.androidmods.core.RunTarget
import com.doview.androidmods.mods
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class QuickRoutinesTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val runtime get() = context.mods.routines

    private fun launch() = instrumentation.startActivitySync(Intent(context, QuickRoutinesActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("routine", "test-wait")) as QuickRoutinesActivity

    private suspend fun node(text: String): AccessibilityNodeInfo = withTimeout(8_000) {
        fun search(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
            if (node.text?.toString() == text) return node
            return (0 until node.childCount).firstNotNullOfOrNull { node.getChild(it)?.let(::search) }
        }
        var found: AccessibilityNodeInfo? = null
        while (found == null) {
            found = instrumentation.uiAutomation.rootInActiveWindow?.let(::search)
            if (found == null) delay(80)
        }
        found
    }

    private suspend fun awaitDismissal(activity: QuickRoutinesActivity) = withTimeout(5_000) {
        // The run reaches history before the picker finishes. NEW_TASK may otherwise reuse it.
        while (!withContext(Dispatchers.Main) { activity.isDestroyed }) delay(40)
    }

    @Test fun onlyRunAfterASelectionAndRespectDisableAndMissingBindings() = runBlocking {
        check(context.packageName.endsWith(".debug"))
        val before = runtime.load().state
        val example = Routine(1, "test-wait", "Wait briefly", "android", listOf(buildJsonObject { put("delayMs", 20) }))
        val missing = Routine(1, "test-missing", "Needs headphones", "android", listOf(
            buildJsonObject { put("delayMs", 6000) },
            buildJsonObject {
                put("action", "bluetooth.inspect")
                put("parameters", buildJsonObject { put("device", "test-no-device") })
            }
        ))
        var activity: QuickRoutinesActivity? = null
        try {
            runtime.update { it.copy(shortcuts = listOf(example, missing)) }
            val first = launch()
            activity = first
            node("Wait briefly")
            assertEquals(before.history, runtime.load().state.history)
            instrumentation.runOnMainSync { first.finish() }
            awaitDismissal(first)
            val picker = launch()
            activity = picker
            var choice = node("Wait briefly")
            while (!choice.isClickable) choice = requireNotNull(choice.parent)
            assertTrue(choice.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            val completed = withTimeout(5_000) {
                runtime.snapshot.first { it?.state?.history?.firstOrNull()?.result?.id == example.id }
            }!!.state.history.first().result
            assertEquals("ok", completed.code)
            assertEquals("quick-actions", completed.source)
            awaitDismissal(picker)
            val check = launch()
            activity = check
            node("Wait briefly")
            runtime.update { it.copy(disabled = it.disabled + example.id) }
            assertEquals("disabled", runtime.run(check, RunTarget(example.id)))
            assertEquals("disabled", runtime.load().state.history.first().result.code)
            assertEquals("setup", withTimeout(3_000) { runtime.run(check, RunTarget(missing.id)) })
            assertTrue(runtime.load().state.history.first().result.steps.isEmpty())
        } finally {
            instrumentation.runOnMainSync { activity?.finish() }
            runtime.update { before }
        }
        Unit
    }
}
