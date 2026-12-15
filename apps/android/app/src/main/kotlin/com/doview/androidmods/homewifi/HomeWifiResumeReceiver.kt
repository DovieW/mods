package com.doview.androidmods.homewifi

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

internal fun Context.hasHomeWifiBackgroundLocation(): Boolean =
    checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

internal fun Context.startHomeWifiIfReady() {
    val config = mods.config.value ?: return
    if (!config.homeWifiHandoffEnabled || config.homeWifiSsid.isBlank() ||
        Build.VERSION.SDK_INT < 31 || homeWifiEndpoint() == null || !canReadHomeWifi() ||
        HomeWifiService.running.value
    ) return
    try {
        ContextCompat.startForegroundService(this, Intent(this, HomeWifiService::class.java))
    } catch (_: IllegalStateException) {
        // The activity may have gone to the background before the start request.
        HomeWifiService.status.value = "Waiting for Android to allow monitoring"
    } catch (_: SecurityException) {
        HomeWifiService.status.value = "Location access is required to watch for home Wi-Fi"
    }
}

class HomeWifiResumeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (Build.VERSION.SDK_INT < 31 || !context.hasHomeWifiBackgroundLocation()) return
        val app = context.mods
        val result = goAsync()
        app.appScope.launch {
            try {
                withTimeoutOrNull(5_000L) { app.config.filterNotNull().first() }
                app.startHomeWifiIfReady()
            } finally {
                result.finish()
            }
        }
    }
}
