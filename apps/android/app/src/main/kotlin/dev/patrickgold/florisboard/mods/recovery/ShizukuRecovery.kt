package dev.patrickgold.florisboard.mods.recovery

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.annotation.SuppressLint
import android.content.Intent
import android.view.accessibility.AccessibilityNodeInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Runs the already-paired Shizuku flow through its own Wireless debugging card. */
internal class ShizukuRecovery(
    private val service: AccessibilityService,
    private val available: () -> Boolean,
    private val safeToInterrupt: () -> Boolean,
) {
    private data class Labels(val wireless: String, val start: String)

    suspend fun start(launch: Intent, ready: suspend () -> Boolean): Boolean? =
        withContext(Dispatchers.Main.immediate) { recover(launch, ready) }

    private suspend fun recover(launch: Intent, ready: suspend () -> Boolean): Boolean? {
        val component = launch.component ?: return null
        if (component.packageName != RecoveryReminders.SHIZUKU ||
            component.className != ShizukuRecoveryActivity.MAIN
        ) return null
        val labels = wirelessLabels() ?: return null
        val previous = service.rootInActiveWindow ?: return null
        if (!canContinue() || !safeToInterrupt()) return null
        val alreadyOpen = isShizuku(previous)
        val previousWindow = previous.windowId
        val task = if (alreadyOpen) null else ShizukuRecoveryActivity.open(service, ::canContinue) ?: return false
        try {
            val pressed = withTimeoutOrNull(4_000L) {
                while (canContinue()) {
                    val root = service.rootInActiveWindow
                    if (root != null && isShizuku(root)) {
                        val button = wirelessStartButton(root, labels.wireless, labels.start)
                        if (button != null && canContinue()) {
                            if (!safeToInterrupt()) return@withTimeoutOrNull false
                            return@withTimeoutOrNull startAndReturn(
                                { pressWirelessStart(button) }, task?.let { it::background },
                            )
                        }
                    } else if (root != null && root.windowId != previousWindow &&
                        !(task != null && root.packageName == service.packageName)
                    ) {
                        break
                    }
                    delay(50)
                }
                false
            }
            if (pressed != true) {
                if (!available() || !safeToInterrupt()) return null
                return ready()
            }

            return withTimeoutOrNull(18_000L) {
                while (canContinue()) {
                    if (ready()) return@withTimeoutOrNull true
                    delay(750)
                }
                false
            } == true
        } finally {
            task?.close()
        }
    }

    private fun canContinue() = available() && RecoveryReminders.onWifi(service)

    private fun isShizuku(node: AccessibilityNodeInfo) =
        node.packageName?.toString() == RecoveryReminders.SHIZUKU

    private fun pressWirelessStart(button: AccessibilityNodeInfo): Boolean = button.performAction(AccessibilityNodeInfo.ACTION_CLICK)

    private fun wirelessStartButton(root: AccessibilityNodeInfo, heading: String, label: String) =
        root.findAccessibilityNodeInfosByViewId("android:id/button1").singleOrNull { button ->
            isShizuku(button) && button.windowId == root.windowId && button.isEnabled &&
                button.isVisibleToUser && button.isClickable && button.text?.toString().equals(label, ignoreCase = true) &&
                button.parent?.let { isShizuku(it) && hasHeading(it, heading) } == true
        }

    private fun hasHeading(root: AccessibilityNodeInfo, heading: String) =
        root.findAccessibilityNodeInfosByText(heading).any {
            isShizuku(it) && it.isVisibleToUser && it.text?.toString() == heading
        }

    @SuppressLint("DiscouragedApi") // Read the installed app's localized fixed card labels when names are retained.
    private fun wirelessLabels(): Labels? {
        val pkg = RecoveryReminders.SHIZUKU
        val resources = runCatching { service.packageManager.getResourcesForApplication(pkg) }.getOrNull()
            ?: return null
        fun label(name: String): String? {
            val id = resources.getIdentifier(name, "string", pkg)
            return if (id == 0) null else resources.getString(id)
        }
        val title = label("home_wireless_adb_title")
        val start = label("home_root_button_start")
        if (title != null && start != null) return Labels(title, start)
        // The distributed APK may strip resource names. Only the verified
        // English card is eligible when the names are unavailable.
        return if (resources.configuration.locales[0].language == "en")
            Labels("Start via Wireless debugging", "Start") else null
    }
}


// This activity only wakes an already-unlocked screen. No keyguard flags are set.
class ShizukuWakeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT < 27 || getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            finish()
            return
        }
        setTurnScreenOn(true)
        window.decorView.postDelayed({ finish() }, 1_250L)
    }

    internal companion object {
        fun open(context: Context): Boolean = runCatching {
            context.startActivity(Intent(context, ShizukuWakeActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
        }.isSuccess
    }
}

// No suspension, window polling or readiness probe between the click and yielding our task.
// Never move a Shizuku task the user opened themselves.
internal fun startAndReturn(press: () -> Boolean, background: (() -> Unit)?): Boolean {
    if (!press()) return false
    background?.invoke()
    return true
}
