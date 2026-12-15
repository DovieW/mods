package dev.patrickgold.florisboard.mods.rotation

import android.content.Context
import android.database.ContentObserver
import android.provider.Settings
import dev.patrickgold.florisboard.mods.system.ModSystemSettings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/** Serializes device-setting changes outside the accessibility callback and UI threads. */
class AppRotationRuntime(private val context: Context) {
    private val changes = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var active = false
    private val key = Settings.System.ACCELEROMETER_ROTATION
    private val deviceState by lazy { context.getSharedPreferences("mods_rotation_device", Context.MODE_PRIVATE) }
    private val settings = object : RotationSettings {
        override val autoRotateEnabled get() = ModSystemSettings.readSwitch(context, key)
        override val canWrite get() = Settings.System.canWrite(context)
        override val ownsChange get() = deviceState.getBoolean("restore_rotation_lock", false)
        override fun setAutoRotate(enabled: Boolean) = ModSystemSettings.writeSwitch(context, key, enabled)

        // The app's allowlisted backup rules keep shared preferences out of device transfers.
        override fun saveOwnership(owned: Boolean): Boolean =
            deviceState.edit().putBoolean("restore_rotation_lock", owned).commit()
    }
    private val observer = object : ContentObserver(null) {
        override fun onChange(selfChange: Boolean) = recheck()
    }

    init {
        CoroutineScope(Dispatchers.IO).launch {
            val session = AppRotationSession(settings)
            var observing = false
            for (change in changes) {
                val selected = active
                session.reconcile(selected)
                val shouldObserve = selected && settings.ownsChange
                if (shouldObserve && !observing) {
                    context.contentResolver.registerContentObserver(Settings.System.getUriFor(key), false, observer)
                } else if (!shouldObserve && observing) {
                    context.contentResolver.unregisterContentObserver(observer)
                }
                observing = shouldObserve
            }
        }
    }

    fun selectApp(selected: Boolean) {
        active = selected
        recheck()
    }

    fun recheck() {
        changes.trySend(Unit)
    }
}
