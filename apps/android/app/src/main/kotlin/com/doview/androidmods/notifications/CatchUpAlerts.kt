package com.doview.androidmods.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import dev.patrickgold.florisboard.R

internal const val CATCH_UP_CHANNEL = "notification-catch-up"
internal const val CATCH_UP_ID = "catch-up-id"
private const val TAG = "notice-digest"

internal fun Context.catchUpAlertsAllowed(): Boolean {
    val manager = getSystemService(NotificationManager::class.java)
    return manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(CATCH_UP_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
}

internal fun Context.showCatchUp(item: CatchUp, update: Boolean = false) {
    if (!catchUpAlertsAllowed()) return
    val manager = getSystemService(NotificationManager::class.java)
    if (update && manager.activeNotifications.none { it.tag == TAG && it.id == item.id.toInt() }) return
    manager.createNotificationChannel(NotificationChannel(CATCH_UP_CHANNEL, "Notification catch-ups",
        NotificationManager.IMPORTANCE_DEFAULT))
    val intent = Intent(this, CatchUpActivity::class.java)
        .setData(("androidmods://catch-up/" + item.id).toUri()).putExtra(CATCH_UP_ID, item.id)
    val open = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val line = item.summary.ifBlank { "Review by app" }
    val alert = Notification.Builder(this, CATCH_UP_CHANNEL)
        .setSmallIcon(R.drawable.mods_icon_notifications)
        .setContentTitle(item.title + " · " + item.count + if (item.count == 1) " notification" else " notifications")
        .setContentText(line).setStyle(Notification.BigTextStyle().bigText(line))
        .setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
        .setOnlyAlertOnce(true).setContentIntent(open).build()
    try { manager.notify(TAG, item.id.toInt(), alert) } catch (_: SecurityException) { /* Grant revoked. */ }
}

internal fun Context.hideCatchUps(id: Long? = null) {
    val manager = getSystemService(NotificationManager::class.java)
    if (id != null) manager.cancel(TAG, id.toInt())
    else manager.activeNotifications.filter { it.tag == TAG }.forEach { manager.cancel(TAG, it.id) }
}
