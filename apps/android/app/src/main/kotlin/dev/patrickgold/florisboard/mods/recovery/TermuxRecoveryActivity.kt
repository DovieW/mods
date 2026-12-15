package dev.patrickgold.florisboard.mods.recovery

import android.app.Activity
import android.content.ActivityNotFoundException
import android.widget.Toast
import dev.patrickgold.florisboard.R
import com.doview.androidmods.mods
import kotlinx.coroutines.launch

/** Invoked by the user's notification tap or the recovery settings screen. */
class TermuxRecoveryActivity : Activity() {
    override fun onPostResume() {
        super.onPostResume()
        if (isFinishing) return
        val started = RecoveryReminders.startTermux(this)
        val event = if (started) RecoveryEvent.START_REQUESTED else RecoveryEvent.OPEN_REQUESTED
        val app = mods
        app.appScope.launch { app.recoveryHistory.record(RecoveryService.SSH, RecoveryTrigger.MANUAL, event) }
        if (started) {
            Toast.makeText(this, R.string.recovery__starting_termux, Toast.LENGTH_SHORT).show()
        } else {
            try {
                val launcher = RecoveryReminders.launchApp(this, RecoveryReminders.TERMUX)
                if (launcher != null) startActivity(launcher)
            } catch (_: ActivityNotFoundException) {
                // Termux may have been removed since the notification was posted.
            }
        }
        RecoveryReminders.recheck(this, delayMs = 10_000L, trigger = RecoveryTrigger.MANUAL)
        finish()
    }
}
