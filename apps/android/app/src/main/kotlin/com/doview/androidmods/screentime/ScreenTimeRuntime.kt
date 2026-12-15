package com.doview.androidmods.screentime

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import com.doview.androidmods.core.INSTAGRAM_PACKAGE
import com.doview.androidmods.core.ScreenTime
import java.time.LocalDate
import java.time.ZonedDateTime

private fun Context.store() = getSharedPreferences("screen-time", Context.MODE_PRIVATE)

internal fun Context.dailyUsage(day: LocalDate = LocalDate.now()): Map<String, Long> {
    val saved = store()
    if (saved.getLong("day", -1) != day.toEpochDay()) return emptyMap()
    return saved.all.mapNotNull { (key, value) ->
        if (key.startsWith("app:") && value is Long) key.removePrefix("app:") to value else null
    }.toMap()
}

@Suppress("DEPRECATION")
internal fun Context.canLimit(app: String): Boolean {
    if (app == packageName) return false
    if (app == INSTAGRAM_PACKAGE) return true
    val pm = packageManager
    val info = runCatching { pm.getApplicationInfo(app, 0) }.getOrNull() ?: return false
    if (info.flags and ApplicationInfo.FLAG_SYSTEM != 0 || pm.getLaunchIntentForPackage(app) == null) return false
    val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    return pm.resolveActivity(home, 0)?.activityInfo?.packageName != app &&
        getSystemService(android.telecom.TelecomManager::class.java)?.defaultDialerPackage != app
}

/** Owned by the accessibility service on its main thread, only while rules are active. */
internal class ScreenTimeRuntime(
    private val service: AccessibilityService,
    val limits: Map<String, Int>,
    private val foreground: () -> String?,
) : BroadcastReceiver() {
    private val handler = Handler(Looper.getMainLooper())
    private val timer = LocalDate.now().let { ScreenTime(it, service.dailyUsage(it)) }
    private val checkpoint = Runnable { refresh(checkpoint = true) }
    private var lastSaved = SystemClock.elapsedRealtime()
    private var lastHome: Long? = null

    init {
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(Intent.ACTION_DATE_CHANGED)
            addAction(Intent.ACTION_TIME_CHANGED)
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
        }
        ContextCompat.registerReceiver(service, this, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_SCREEN_OFF) pause() else refresh()
    }

    private fun current(): String? {
        if (!service.getSystemService(PowerManager::class.java).isInteractive ||
            service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) return null
        return foreground()?.takeIf { it in limits && service.canLimit(it) }
    }

    fun refresh(checkpoint: Boolean = false) = update(current(), checkpoint)
    private fun pause() = update(null, true)

    private fun update(app: String?, checkpoint: Boolean) {
        handler.removeCallbacks(this.checkpoint)
        val previous = timer.focused
        if (app == null && previous == null) return
        val now = ZonedDateTime.now()
        val day = now.toLocalDate()
        val wall = now.toInstant().toEpochMilli()
        val elapsed = SystemClock.elapsedRealtime()
        val used = timer.transition(app, day, elapsed, wall - day.atStartOfDay(now.zone).toInstant().toEpochMilli())
        val remaining = (limits[app] ?: 0) * 60_000L - used
        if (checkpoint || previous != app || remaining <= 0 || elapsed - lastSaved >= 30_000L) {
            service.store().edit {
                clear()
                putLong("day", day.toEpochDay())
                timer.usage().forEach { (pkg, ms) -> putLong("app:" + pkg, ms) }
            }
            lastSaved = elapsed
        }
        if (app == null) {
            lastHome = null
            return
        }
        if (remaining <= 0) {
            // A window may have changed since the event. Never dismiss the intervening app.
            if (current() != app) {
                pause()
                return
            }
            if (elapsed - (lastHome ?: -500L) >= 500L) {
                if (service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)) {
                    Toast.makeText(service, "Daily limit reached. See Android Mods → Screen time.", Toast.LENGTH_SHORT).show()
                }
                lastHome = elapsed
            }
            handler.postDelayed(this.checkpoint, 750L)
            return
        }
        val midnight = day.plusDays(1).atStartOfDay(now.zone).toInstant().toEpochMilli()
        val delay = minOf(remaining, midnight - wall, 30_000L - (elapsed - lastSaved))
        handler.postDelayed(this.checkpoint, delay.coerceAtLeast(1))
    }

    fun close() {
        service.unregisterReceiver(this)
        pause()
    }
}
