package com.doview.androidmods.notifications

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.doview.androidmods.core.NotificationSettings
import com.doview.androidmods.core.atMinute
import com.doview.androidmods.mods
import java.time.ZonedDateTime
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

internal fun nextDaily(minute: Int, at: ZonedDateTime): Long {
    val date = at.toLocalDate()
    val today = date.atMinute(minute, at.zone)
    return (if (today > at.toInstant()) today else date.plusDays(1).atMinute(minute, at.zone)).toEpochMilli()
}

internal fun NotificationSettings.nextEvent(at: ZonedDateTime, state: LocalNotices, reminder: Long?): Long? {
    if (!enabled) return null
    val now = at.toInstant().toEpochMilli()
    return buildList {
        add(state.focusUntil)
        add(state.pauseUntil)
        add(state.dailyDue)
        add(state.expireDue)
        reminder?.let { add(it) }
        for (schedule in schedules) if (schedule.enabled) schedule.window.nextBoundary(at)?.let { add(it) }
        for (rule in rules) if (rule.enabled) {
            add(rule.expires)
            rule.window?.nextBoundary(at)?.let { add(it) }
        }
    }.filter { it > now }.minOrNull()
}

internal fun Context.exactAllowed() =
    Build.VERSION.SDK_INT < 31 || getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

internal fun Context.arrangeNotices(at: Long?) {
    val manager = getSystemService(AlarmManager::class.java)
    val intent = Intent(this, NoticeAlarm::class.java)
    val flags = PendingIntent.FLAG_IMMUTABLE or (if (at == null) PendingIntent.FLAG_NO_CREATE else PendingIntent.FLAG_UPDATE_CURRENT)
    val alarm = PendingIntent.getBroadcast(this, 0, intent, flags) ?: return
    if (at == null) {
        manager.cancel(alarm)
        alarm.cancel()
    } else {
        if (exactAllowed()) try {
            manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm)
            return
        } catch (_: SecurityException) { /* Exact-alarm permission changed. */ }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm)
    }
}

class NoticeAlarm : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val result = goAsync()
        val app = context.mods
        app.appScope.launch(Dispatchers.IO) {
            try {
                withTimeoutOrNull(8_000) {
                    val settings = app.config.filterNotNull().first().notifications
                    if (settings.enabled) app.notices.tick(intent.action == Intent.ACTION_TIMEZONE_CHANGED ||
                        intent.action == Intent.ACTION_TIME_CHANGED)
                }
            } finally { result.finish() }
        }
    }
}

class NoticeFocusTile : TileService() {
    private var watch: Job? = null

    override fun onStartListening() {
        super.onStartListening()
        watch?.cancel()
        val runtime = mods.notices
        watch = mods.appScope.launch {
            combine(mods.config, runtime.local, runtime.connected) { config, state, connected ->
                when {
                    !connected || state == null || config?.notifications?.enabled != true -> Tile.STATE_UNAVAILABLE
                    state.focusUntil > System.currentTimeMillis() -> Tile.STATE_ACTIVE
                    else -> Tile.STATE_INACTIVE
                }
            }.distinctUntilChanged().collect { status ->
                qsTile?.apply { state = status; updateTile() }
            }
        }
    }

    override fun onStopListening() {
        watch?.cancel()
        watch = null
        super.onStopListening()
    }

    override fun onClick() {
        super.onClick()
        if (isLocked) unlockAndRun { mods.notices.toggleFocus() } else mods.notices.toggleFocus()
    }
}
