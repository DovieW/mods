package com.doview.androidmods.device

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.mods
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import dev.patrickgold.florisboard.mods.system.ModSystemSettings
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal class SmartDnd(private val context: Context) {
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val state = MutableStateFlow("Off")
    val status = state.asStateFlow()
    private val saved = context.getSharedPreferences("smart-dnd-owned-vibration", Context.MODE_PRIVATE)
    private val handler = Handler(Looper.getMainLooper())
    private val samsung = Build.MANUFACTURER.equals("samsung", ignoreCase = true)
    private val controls = buildList {
        add(Control(Settings.System.VIBRATE_ON, "previous-vibrate-on", "1"))
        add(Control(Settings.System.HAPTIC_FEEDBACK_ENABLED))
        if (samsung) {
            add(Control("VIB_FEEDBACK_MAGNITUDE"))
            add(Control("keyboard_vibration_enabled"))
            add(Control("navigation_gestures_vibrate"))
        }
    }
    private var watching = false
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = reconcile()
    }

    fun update(enabled: Boolean) {
        if (enabled && !watching) {
            ContextCompat.registerReceiver(context, receiver, IntentFilter().apply {
                addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)
                addAction(NotificationManager.ACTION_NOTIFICATION_POLICY_ACCESS_GRANTED_CHANGED)
            }, ContextCompat.RECEIVER_NOT_EXPORTED)
            watching = true
        } else if (!enabled && watching) {
            context.unregisterReceiver(receiver)
            watching = false
        }
        reconcile()
    }

    fun reconcile() = reconcile(allowBridge = true)

    private fun reconcile(allowBridge: Boolean) {
        if (!watching && !saved.getBoolean(BRIDGE_USED, false) && controls.none { saved.contains(it.snapshot) }) {
            state.value = "Off"
            return
        }
        state.value = try {
            updateVibration(allowBridge)
        } catch (_: SecurityException) {
            "Android denied access to the vibration setting"
        }
    }

    private fun updateVibration(allowBridge: Boolean): String {
        val allowed = notifications.isNotificationPolicyAccessGranted
        val dnd = watching && allowed && notifications.currentInterruptionFilter in DND_FILTERS
        val canWrite = Settings.System.canWrite(context)
        if (!canWrite && (dnd || controls.any { saved.contains(it.snapshot) })) {
            return if (dnd) "Allow changes to system settings" else "Allow changes to system settings to restore vibration"
        }
        val failures = if (canWrite) controls.count { !applyVibration(it, dnd) } else 0
        val usedBridge = saved.getBoolean(BRIDGE_USED, false)
        if (samsung && allowBridge && (dnd && failures > 0 || !dnd && usedBridge) && runBridge(dnd)) {
            saved.edit().putBoolean(BRIDGE_USED, true).apply()
            handler.postDelayed({ reconcile(allowBridge = false) }, 2200)
            return if (dnd) "Turning off Samsung vibration…" else "Restoring Samsung vibration…"
        }
        if (!dnd && failures == 0 && usedBridge && !allowBridge) saved.edit().remove(BRIDGE_USED).apply()
        if (failures > 0) return if (dnd) "Android blocked some vibration settings" else "Couldn’t restore all vibration settings"
        if (!watching) return "Off"
        if (!allowed) return "Allow Do Not Disturb access"
        if (!canWrite) return "Allow changes to system settings"
        return if (dnd) "Vibration off during Do Not Disturb" else "Waiting for Do Not Disturb"
    }

    private fun applyVibration(control: Control, dnd: Boolean): Boolean = try {
        val resolver = context.contentResolver
        val previous = saved.getString(control.snapshot, null)
        val current = Settings.System.getString(resolver, control.setting) ?: control.default
        when {
            dnd && current != null && current != OFF ->
                saved.edit().putString(control.snapshot, current).commit() &&
                    Settings.System.putString(resolver, control.setting, OFF)
            !dnd && previous != null ->
                (current != OFF || Settings.System.putString(resolver, control.setting, previous)) &&
                    saved.edit().remove(control.snapshot).commit()
            else -> true
        }
    } catch (_: IllegalArgumentException) {
        false
    } catch (_: SecurityException) {
        false
    }

    private data class Control(val setting: String, val snapshot: String = setting, val default: String? = null)

    private fun runBridge(mute: Boolean): Boolean {
        if (context.checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) return false
        val request = Intent("com.termux.RUN_COMMAND").setClassName("com.termux", "com.termux.app.RunCommandService")
            .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/home/.local/bin/termux-smart-dnd")
            .putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf(if (mute) "sync" else "restore"))
            .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
        return runCatching { context.startForegroundService(request) != null }.getOrDefault(false)
    }

    private companion object {
        const val OFF = "0"
        const val BRIDGE_USED = "samsung-bridge-used"
        val DND_FILTERS = setOf(NotificationManager.INTERRUPTION_FILTER_PRIORITY,
            NotificationManager.INTERRUPTION_FILTER_NONE, NotificationManager.INTERRUPTION_FILTER_ALARMS)
    }
}

@Composable
internal fun SmartDndScreen(enabled: Boolean, setEnabled: (Boolean) -> Unit) {
    val context = LocalContext.current
    val runtime = context.mods.smartDnd
    val status by runtime.status.collectAsStateWithLifecycle()
    LifecycleResumeEffect(runtime) {
        runtime.reconcile()
        onPauseOrDispose { }
    }
    Column(Modifier.padding(16.dp)) {
        Toggle("Turn off vibration during Do Not Disturb", enabled, setEnabled)
        Text(status)
        Text("Smart DND restores your vibration setting when Do Not Disturb ends.", Modifier.padding(top = 8.dp))
        LinkRow("Do Not Disturb access") { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)) }
        LinkRow("Allow changes to system settings") { context.startActivity(ModSystemSettings.permissionIntent(context)) }
    }
}
