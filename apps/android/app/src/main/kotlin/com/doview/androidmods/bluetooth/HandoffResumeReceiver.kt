package com.doview.androidmods.bluetooth

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.doview.androidmods.mods
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

// A saved token means Start listener was previously selected. Only that button
// may provision a new listener. A pending radio restore survives disabling it.
internal fun shouldResumeHandoff(
    enabled: Boolean,
    paired: Boolean,
    restorePending: Boolean,
    nearbyGranted: Boolean,
    bridgeGranted: Boolean,
) = nearbyGranted && bridgeGranted && (restorePending || (enabled && paired))

internal fun Context.resumeHandoffIfReady() {
    if (Build.VERSION.SDK_INT < 31 || HandoffService.running) return
    val enabled = mods.config.value?.bluetoothHandoffEnabled ?: return
    val prefs = handoffPrefs()
    if (!shouldResumeHandoff(
            enabled, prefs.contains("token"), prefs.contains(HandoffService.RESTORE),
            checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED,
            checkSelfPermission(HandoffBridge.PERMISSION) == PackageManager.PERMISSION_GRANTED,
        )
    ) return
    try {
        ContextCompat.startForegroundService(this, Intent(this, HandoffService::class.java))
    } catch (_: IllegalStateException) {
        HandoffService.status.value = "Open Bluetooth audio handoff and select Start listener"
    } catch (_: SecurityException) {
        HandoffService.status.value = "Check Nearby devices and Termux access, then select Start listener"
    }
}

class HandoffResumeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (Build.VERSION.SDK_INT < 31) return
        val app = context.mods
        val pending = goAsync()
        app.appScope.launch {
            try {
                withTimeoutOrNull(5_000L) { app.config.filterNotNull().first() }
                app.resumeHandoffIfReady()
            } finally {
                pending.finish()
            }
        }
    }
}
