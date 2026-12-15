package dev.patrickgold.florisboard.dictate.overlay

import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import com.doview.androidmods.mods
import com.doview.androidmods.platform.ModsAccessibilityService
import dev.patrickgold.florisboard.app.FlorisAppActivity
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

class DictationShortcutActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
        lifecycleScope.launch {
            lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
            if (intent.action == HARDWARE_ACTION) {
                ModsAccessibilityService.consumeHardwareShortcut()
            } else {
                val settings = withTimeoutOrNull(800) { mods.config.first { it != null } }
                if (settings?.dictation?.launchShortcut != true || !ModsAccessibilityService.launchShortcut()) {
                    startActivity(Intent(this@DictationShortcutActivity, FlorisAppActivity::class.java).apply {
                        action = Intent.ACTION_MAIN
                        addCategory(Intent.CATEGORY_LAUNCHER)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    })
                }
            }
            finish()
        }
    }

    companion object {
        internal const val HARDWARE_ACTION = "com.doview.androidmods.HARDWARE_SHORTCUT"
    }
}
