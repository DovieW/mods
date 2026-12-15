package com.doview.androidmods.bus

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat
import com.doview.androidmods.core.ModId
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.app.FlorisAppActivity

internal object BusArrivalAlarm {
    // The previous channel was vibration-only. Android keeps the sound of an existing channel.
    const val CHANNEL = "bus-arrival-alarm"
    private const val ARRIVAL_ID = 3511
    private const val TEST_ID = 3512
    private const val DISMISS = "com.doview.androidmods.bus.DISMISS_ALARM"

    fun available(context: Context): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Bus arrival alarm", NotificationManager.IMPORTANCE_HIGH).apply {
                val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM), attributes)
                vibrationPattern = longArrayOf(0, 600, 200, 600, 200, 600)
                enableVibration(true)
            })
        }
        if (!manager.areNotificationsEnabled()) return false
        val importance = manager.getNotificationChannel(CHANNEL)?.importance ?: return false
        return importance != NotificationManager.IMPORTANCE_NONE
    }

    fun arrive(context: Context, trip: BusTrip) =
        post(context, ARRIVAL_ID, "Approaching " + trip.stop.name,
            trip.reminder.ifBlank { "Get ready to get off." }, 60_000L)

    fun test(context: Context) =
        post(context, TEST_ID, "Test arrival alarm", "Tap Dismiss to stop the alarm.", 12_000L)

    private fun post(context: Context, id: Int, title: String, message: String, timeoutMillis: Long): Boolean {
        if (!available(context)) return false
        val dismiss = PendingIntent.getBroadcast(context, id,
            Intent(context, BusAlarmDismissReceiver::class.java).setAction(DISMISS).putExtra("id", id),
            PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(context, 0,
            Intent(context, FlorisAppActivity::class.java).putExtra("screen", ModId.BUS_REMINDER.id),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.mods_ic_bus)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setTimeoutAfter(timeoutMillis)
            .addAction(0, "Dismiss", dismiss)
            .build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        return try {
            context.getSystemService(NotificationManager::class.java).notify(id, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    fun dismiss(context: Context, intent: Intent) {
        val id = intent.getIntExtra("id", -1)
        if (intent.action == DISMISS && (id == ARRIVAL_ID || id == TEST_ID)) {
            context.getSystemService(NotificationManager::class.java).cancel(id)
        }
    }

    fun clear(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.cancel(ARRIVAL_ID)
        manager.cancel(TEST_ID)
    }
}

class BusAlarmDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = BusArrivalAlarm.dismiss(context, intent)
}
