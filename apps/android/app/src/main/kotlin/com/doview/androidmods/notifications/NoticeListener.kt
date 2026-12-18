package com.doview.androidmods.notifications

import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.doview.androidmods.core.NoticeAction
import com.doview.androidmods.core.NoticeInput
import com.doview.androidmods.mods

internal fun Context.hasNoticeAccess(): Boolean = runCatching {
    val component = ComponentName(this, NoticeListener::class.java)
    if (Build.VERSION.SDK_INT >= 27) getSystemService(NotificationManager::class.java)
        .isNotificationListenerAccessGranted(component)
    else Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
        .orEmpty().split(':').any { ComponentName.unflattenFromString(it) == component }
}.getOrDefault(false)

internal data class PostedNotice(val key: String, val at: Long, val input: NoticeInput, val channelName: String)

private val protectedPackages = setOf("android", "com.android.systemui", "com.android.providers.downloads",
    "com.android.permissioncontroller", "com.samsung.knox.securefolder", "com.samsung.android.knox.containercore")
private val protectedCategories = setOf(Notification.CATEGORY_CALL, Notification.CATEGORY_ALARM,
    Notification.CATEGORY_SERVICE, Notification.CATEGORY_TRANSPORT, Notification.CATEGORY_SYSTEM,
    "navigation", Notification.CATEGORY_PROGRESS, "missed_call", "emergency", "car_emergency",
    "safety", "stopwatch", "workout", "location_sharing")

private fun CharSequence?.plain(max: Int) = this?.take(max)?.toString()?.trim().orEmpty()

@Suppress("DEPRECATION")
internal fun StatusBarNotification.snapshot(ownPackage: String, channelLabel: String): PostedNotice? {
    if (user != Process.myUserHandle() || packageName == ownPackage || packageName in protectedPackages ||
        isOngoing || !isClearable) return null
    val item = notification
    if (item.visibility == Notification.VISIBILITY_SECRET || item.category in protectedCategories ||
        item.fullScreenIntent != null || item.flags and (Notification.FLAG_FOREGROUND_SERVICE or
            Notification.FLAG_GROUP_SUMMARY or Notification.FLAG_ONGOING_EVENT or Notification.FLAG_NO_CLEAR) != 0) return null
    val extras = item.extras ?: return null
    if (extras.containsKey(Notification.EXTRA_MEDIA_SESSION)) return null
    val message = extras.getParcelableArray(Notification.EXTRA_MESSAGES)?.lastOrNull() as? Bundle
    val title = extras.getCharSequence(Notification.EXTRA_TITLE).plain(300)
    val sender = (message?.getCharSequence("sender") ?: if (Build.VERSION.SDK_INT >= 28)
        message?.getParcelable<android.app.Person>("sender_person")?.name else null).plain(160)
        .ifEmpty { if (item.category == Notification.CATEGORY_MESSAGE) title else "" }
    val text = message?.getCharSequence("text").plain(2048)
        .ifEmpty { extras.getCharSequence(Notification.EXTRA_BIG_TEXT).plain(2048) }
        .ifEmpty { extras.getCharSequence(Notification.EXTRA_TEXT).plain(2048) }
        .ifEmpty { extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.takeLast(8)
            ?.joinToString("\n") { it.plain(256) }?.take(2048).orEmpty() }
    if ((title.isEmpty() && text.isEmpty()) || PrivateNotice.sensitive("$sender $title", text)) return null
    val channel = item.channelId.orEmpty()
    if (channel.length > 1000) return null
    return PostedNotice(key, postTime, NoticeInput(packageName, channel, sender, title, text), channelLabel.ifBlank { channel })
}

/** A separate grant from the media observer. No scan of the existing shade on connection. */
class NoticeListener : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        mods.notices.connect(this)
    }

    override fun onListenerDisconnected() {
        mods.notices.disconnect(this)
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        mods.notices.disconnect(this)
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification, rankingMap: RankingMap) {
        val runtime = mods.notices
        if (!runtime.acceptsPost(this, sbn.packageName, sbn.postTime)) return
        // Malformed extras belong to a different app. Never log the exception or raw payload.
        val post = runCatching {
            val ranking = Ranking()
            val label = if (rankingMap.getRanking(sbn.key, ranking)) ranking.channel?.name.plain(180) else ""
            sbn.snapshot(packageName, label)
        }.getOrNull() ?: return
        runtime.post(this, post)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        if (sbn.user == Process.myUserHandle() && mods.notices.capturing(this, sbn.packageName))
            mods.notices.removed(this, sbn.key, sbn.postTime)
    }

    internal fun current(row: SavedNotice): StatusBarNotification? =
        getActiveNotifications(arrayOf(row.systemKey))?.singleOrNull()?.takeIf {
            it.postTime == row.posted && it.key == row.systemKey &&
                it.snapshot(packageName, row.channelName)?.input == row.input()
        }

    internal fun act(row: SavedNotice, action: NoticeAction, minutes: Int): Boolean {
        if (current(row) == null) return false
        when (action) {
            NoticeAction.SNOOZE -> snoozeNotification(row.systemKey, minutes * 60_000L)
            NoticeAction.HOLD, NoticeAction.SILENCE, NoticeAction.DISMISS -> cancelNotification(row.systemKey)
            NoticeAction.ALLOW -> return false
        }
        return true
    }
}
