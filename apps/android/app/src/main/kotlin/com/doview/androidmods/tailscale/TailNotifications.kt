package com.doview.androidmods.tailscale

import android.app.*
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.format.DateFormat
import androidx.core.app.NotificationCompat
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.app.FlorisAppActivity

private const val CHANNEL = "tailscale_timers"
private const val RECOVERY = 24777
private const val EXIT = 24778
private val delays = listOf(5, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440)
internal fun duration(minutes: Int) = when (minutes) {
    1440 -> "1 day"
    60 -> "1 hour"
    else -> if (minutes % 60 == 0) "${minutes / 60} hours" else "$minutes minutes"
}

internal fun Context.pickDelay(title: String, done: () -> Unit = {}, choose: (Int) -> Unit) {
    AlertDialog.Builder(this).setTitle(title)
        .setItems(delays.map(::duration).toTypedArray()) { _, index -> choose(delays[index]) }
        .setNegativeButton(android.R.string.cancel, null).setOnDismissListener { done() }.show()
}

internal fun Context.dueTime(time: Long): String =
    DateFormat.format("EEE", time).toString() + " " + DateFormat.getTimeFormat(this).format(java.util.Date(time))

class DelayActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val token = intent.getLongExtra("token", 0)
        val extend = intent.action == TailAction.EXTEND.name
        if (token <= 0) return finish()
        pickDelay(if (extend) "Extend exit node timer by" else "Reconnect in", { finish() }) {
            mods.tailTimers.submit(TailCommand(if (extend) TailAction.EXTEND else TailAction.DEFER, it, token))
        }
    }
}

internal class TailNotifications(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    fun allowed() = manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    fun update(status: TailStatus, now: Long) {
        val t = status.timers
        if (!allowed()) {
            manager.cancel(RECOVERY)
            manager.cancel(EXIT)
            return
        }
        if (t.reconnectAt == 0L && !t.attempted) manager.cancel(RECOVERY)
        else {
            val detail = when {
                t.attempted -> "Reconnect requested. Check Tailscale if still offline."
                t.reconnectAt > now -> "Reconnect scheduled for ${context.dueTime(t.reconnectAt)}"
                status.vpn == VpnState.OTHER -> "Waiting for the other VPN to disconnect"
                status.vpn == VpnState.UNAVAILABLE -> "Waiting for Tailscale"
                else -> "Waiting for internet access"
            }
            val notice = build("Tailscale recovery", detail)
                .addAction(0, "Defer", action(TailAction.DEFER, t.revision))
                .addAction(0, "Keep off", action(TailAction.PAUSE, t.revision))
            if (status.vpn == VpnState.DOWN)
                notice.addAction(0, "Connect", action(TailAction.CONNECT, t.revision))
            manager.notify(RECOVERY, notice.build())
        }
        if (t.exitAt == 0L) manager.cancel(EXIT)
        else {
            val detail = if (t.exitAt > now) "Stop using exit node at ${context.dueTime(t.exitAt)}" else "Waiting for Tailscale"
            manager.notify(EXIT, build("Tailscale exit node", detail)
                .addAction(0, "Extend", action(TailAction.EXTEND, t.exitRevision))
                .addAction(0, "Cancel timer", action(TailAction.CANCEL, t.exitRevision))
                .addAction(0, "Stop now", action(TailAction.CLEAR, t.exitRevision)).build())
        }
    }

    private fun build(title: String, text: String): NotificationCompat.Builder {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Tailscale timers", NotificationManager.IMPORTANCE_LOW)
            .apply { setSound(null, null); enableVibration(false) })
        val open = Intent(context, FlorisAppActivity::class.java).putExtra("screen", "tailscale")
        return NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.mods_icon_vpn)
            .setSilent(true).setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false)
            .setContentTitle(title).setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(PendingIntent.getActivity(context, RECOVERY, open, PendingIntent.FLAG_IMMUTABLE))
    }

    private fun action(action: TailAction, token: Long): PendingIntent {
        val dialog = action == TailAction.DEFER || action == TailAction.EXTEND
        val target = if (dialog) DelayActivity::class.java else TailReceiver::class.java
        val intent = Intent(context, target).setAction(action.name).putExtra("token", token)
            .setData(Uri.parse("mods-timer://action/$token"))
        return if (dialog) PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
        else PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }
}
