package dev.patrickgold.florisboard.mods.recovery

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.doview.androidmods.mods
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

class RecoveryBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val app = context.mods
        val result = goAsync()
        app.appScope.launch {
            try {
                val config = withTimeoutOrNull(5_000L) { app.config.filterNotNull().first() }
                if (config?.recoveryEnabled == true) RecoveryReminders.scheduleBootCheck(app)
            } finally {
                result.finish()
            }
        }
    }
}
