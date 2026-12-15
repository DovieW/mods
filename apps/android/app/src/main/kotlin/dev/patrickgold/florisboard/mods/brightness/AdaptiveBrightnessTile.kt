package dev.patrickgold.florisboard.mods.brightness

import android.app.PendingIntent
import android.content.Intent
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.mods.system.ModSystemSettings

class AdaptiveBrightnessTile : TileService() {
    private val mode = Settings.System.SCREEN_BRIGHTNESS_MODE
    private var observing = false
    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = refreshTile()
    }

    override fun onStartListening() {
        super.onStartListening()
        if (mods.config.value?.brightnessEnabled == true && !observing) {
            contentResolver.registerContentObserver(Settings.System.getUriFor(mode), false, observer)
            observing = true
        }
        refreshTile()
    }

    override fun onStopListening() {
        stopObserving()
        super.onStopListening()
    }

    override fun onDestroy() {
        stopObserving()
        super.onDestroy()
    }

    override fun onClick() {
        super.onClick()
        if (mods.config.value?.brightnessEnabled != true) return
        if (isSecure && isLocked) unlockAndRun(::toggle) else toggle()
    }

    private fun toggle() {
        if (!Settings.System.canWrite(this)) {
            openPermissionSettings()
            return
        }
        val enableAdaptive = !ModSystemSettings.readSwitch(this, mode)
        if (!ModSystemSettings.writeSwitch(this, mode, enableAdaptive)) {
            Toast.makeText(this, R.string.mods__brightness_change_failed, Toast.LENGTH_SHORT).show()
        }
        refreshTile()
    }

    private fun refreshTile() {
        val tile = qsTile ?: return
        val enabled = mods.config.value?.brightnessEnabled == true
        val allowed = enabled && Settings.System.canWrite(this)
        val adaptive = ModSystemSettings.readSwitch(this, mode)
        tile.state = when {
            !enabled -> Tile.STATE_UNAVAILABLE
            allowed && adaptive -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle = getString(
                when {
                    !allowed -> R.string.mods__system_settings_needed
                    adaptive -> R.string.mods__brightness_adaptive
                    else -> R.string.mods__brightness_manual
                },
            )
        }
        tile.updateTile()
    }

    private fun stopObserving() {
        if (observing) {
            contentResolver.unregisterContentObserver(observer)
            observing = false
        }
    }

    @Suppress("DEPRECATION")
    @android.annotation.SuppressLint("StartActivityAndCollapseDeprecated")
    private fun openPermissionSettings() {
        val intent = ModSystemSettings.permissionIntent(this).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pending = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
            startActivityAndCollapse(pending)
        } else {
            startActivityAndCollapse(intent)
        }
    }
}
