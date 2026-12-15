package dev.patrickgold.florisboard.mods.recovery

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.app.job.JobService
import android.app.job.JobParameters
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkRequest
import android.net.NetworkCapabilities
import android.os.PersistableBundle
import android.os.PowerManager
import android.os.SystemClock
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.doview.androidmods.ModsApplication
import com.doview.androidmods.platform.ModsAccessibilityService
import dev.patrickgold.florisboard.R
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal object RecoveryReminders {
    const val TERMUX = "com.termux"
    const val SHIZUKU = "moe.shizuku.privileged.api"
    const val TERMUX_PERMISSION = "com.termux.permission.RUN_COMMAND"

    private const val CHANNEL = "phone_service_recovery"
    private const val SHIZUKU_CHANNEL = "shizuku_recovery_silent"
    private const val PERIODIC_JOB = 24580
    private const val RECHECK_JOB = 24581
    private const val TERMUX_NOTICE = 24582
    private const val SHIZUKU_NOTICE = 24583
    private const val BOOT_JOB = 24584
    private const val HEALTH_PORT = 17842
    private val checkLock = Mutex()
    private var reminderFollowUp: Job? = null
    private val shizukuRetry = ShizukuRetry()
    private var shizukuWatch: Job? = null
    private var loggedUnlockWait = false
    private var termuxStartAttempted = false
    private var unlockReceiver: BroadcastReceiver? = null

    private fun watchPostedReminders(context: Context, justPosted: Boolean = false) {
        if (reminderFollowUp?.isActive == true) return
        val app = context.applicationContext as ModsApplication
        val notifications = app.getSystemService(NotificationManager::class.java)
        if (!justPosted && activeReminderIds(notifications).isEmpty()) return
        val power = app.getSystemService(PowerManager::class.java)
        reminderFollowUp = app.appScope.launch {
            while (true) {
                delay(if (power.isInteractive) 6_000L else 30_000L)
                if (!shouldKeepReminders(app, notifications)) break
            }
        }
    }

    private fun activeReminderIds(notifications: NotificationManager) =
        notifications.activeNotifications.filter {
            it.tag == null && (it.id == TERMUX_NOTICE || it.id == SHIZUKU_NOTICE)
        }.map { it.id }

    private suspend fun shouldKeepReminders(app: ModsApplication, notifications: NotificationManager): Boolean = checkLock.withLock {
        val active = activeReminderIds(notifications)
        if (active.isEmpty()) return@withLock false
        val health = withContext(Dispatchers.IO) { readHealth() }
        app.recoveryHistory.observe(RecoveryTrigger.REMINDER, statusOf(health?.sshReady, launchApp(app, TERMUX) != null),
            statusOf(health?.shizukuReady, launchApp(app, SHIZUKU) != null))
        if (health?.sshReady == true) {
            termuxStartAttempted = false
            notifications.cancel(TERMUX_NOTICE)
        }
        if (health?.shizukuReady == true) {
            shizukuReady(notifications)
        }
        (TERMUX_NOTICE in active && health?.sshReady != true) ||
            (SHIZUKU_NOTICE in active && health?.shizukuReady != true)
    }

    private val wifiNetworks = ConcurrentHashMap.newKeySet<Network>()
    private var wifiCallback: ConnectivityManager.NetworkCallback? = null

    private fun watchWifi(context: Context, enabled: Boolean) {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        if (!enabled) {
            wifiCallback?.let(connectivity::unregisterNetworkCallback)
            wifiCallback = null
            wifiNetworks.clear()
            return
        }
        if (wifiCallback != null) return
        val app = context.applicationContext as ModsApplication
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (wifiNetworks.add(network)) app.appScope.launch { check(app, RECHECK_JOB, RecoveryTrigger.WIFI) }
            }

            override fun onLost(network: Network) {
                if (wifiNetworks.remove(network)) app.appScope.launch { check(app, RECHECK_JOB, RecoveryTrigger.WIFI) }
            }
        }
        val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
        connectivity.registerNetworkCallback(request, callback)
        wifiCallback = callback
    }

    private fun watchUnlock(app: ModsApplication, enabled: Boolean) {
        val registered = unlockReceiver
        if (enabled && registered == null) {
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context?, intent: Intent?) {
                    when (intent?.action) {
                        Intent.ACTION_USER_PRESENT -> {
                            app.appScope.launch { check(app, RECHECK_JOB, RecoveryTrigger.UNLOCK) }
                        }
                        Intent.ACTION_SCREEN_ON -> app.appScope.launch { check(app, RECHECK_JOB, RecoveryTrigger.SCREEN_ON) }
                    }
                }
            }
            ContextCompat.registerReceiver(app, receiver, IntentFilter().apply {
                addAction(Intent.ACTION_USER_PRESENT)
                addAction(Intent.ACTION_SCREEN_ON)
            }, ContextCompat.RECEIVER_NOT_EXPORTED)
            unlockReceiver = receiver
        } else if (!enabled && registered != null) {
            app.unregisterReceiver(registered)
            unlockReceiver = null
        }
    }

    fun onWifi(context: Context): Boolean {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        return wifiNetworks.isNotEmpty() || connectivity.getNetworkCapabilities(connectivity.activeNetwork)
            ?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
    }

    private fun watchShizuku(app: ModsApplication, enabled: Boolean) {
        if (!enabled) {
            shizukuWatch?.cancel()
            shizukuWatch = null
            return
        }
        if (shizukuWatch?.isActive == true) return
        shizukuWatch = app.appScope.launch {
            while (true) {
                delay(12_000L)
                if (onWifi(app)) check(app, RECHECK_JOB, RecoveryTrigger.WATCH)
            }
        }
    }

    fun syncSchedule(context: ModsApplication, enabled: Boolean, autoStart: Boolean) {
        watchWifi(context, enabled)
        watchUnlock(context, enabled && autoStart)
        watchShizuku(context, enabled)
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (enabled) {
            val notifications = context.getSystemService(NotificationManager::class.java)
            if (notifications.activeNotifications.any {
                    it.tag == null && it.id == SHIZUKU_NOTICE && it.notification.channelId != SHIZUKU_CHANNEL
                }
            ) notifications.cancel(SHIZUKU_NOTICE)
            watchPostedReminders(context)
            if (scheduler.getPendingJob(PERIODIC_JOB) == null) {
                scheduler.schedule(
                    job(context, PERIODIC_JOB).setPeriodic(15 * 60_000L).setPersisted(true).build(),
                )
            }
            recheck(context)
        } else {
            reminderFollowUp?.cancel()
            reminderFollowUp = null
            shizukuRetry.reset()
            termuxStartAttempted = false
            scheduler.cancel(PERIODIC_JOB)
            scheduler.cancel(RECHECK_JOB)
            scheduler.cancel(BOOT_JOB)
            context.getSystemService(NotificationManager::class.java).apply {
                cancel(TERMUX_NOTICE)
                cancel(SHIZUKU_NOTICE)
            }
        }
    }

    fun recheck(context: Context, delayMs: Long = 0L, trigger: RecoveryTrigger = RecoveryTrigger.STARTUP) {
        context.getSystemService(JobScheduler::class.java).schedule(
            job(context, RECHECK_JOB).setMinimumLatency(delayMs)
                .setExtras(PersistableBundle().apply { putString("trigger", trigger.name) }).build(),
        )
    }

    fun scheduleBootCheck(context: Context) {
        context.getSystemService(JobScheduler::class.java).schedule(
            job(context, BOOT_JOB).setMinimumLatency(45_000L).setOverrideDeadline(90_000L).build(),
        )
    }

    fun isBootCheck(id: Int) = id == BOOT_JOB

    private fun job(context: Context, id: Int) =
        JobInfo.Builder(id, ComponentName(context, RecoveryReminderJob::class.java))

    fun canStartTermux(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, TERMUX_PERMISSION) == PackageManager.PERMISSION_GRANTED

    fun startTermux(context: Context): Boolean {
        if (!canStartTermux(context)) return false
        val intent = Intent("com.termux.RUN_COMMAND")
            .setClassName(TERMUX, "com.termux.app.RunCommandService")
            .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/home/.local/bin/termux-mods-start")
            .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
        return try {
            context.startForegroundService(intent) != null
        } catch (_: SecurityException) {
            false
        } catch (_: IllegalStateException) {
            false
        }
    }

    private suspend fun waitForTermux(app: ModsApplication): RecoveryHealth? = withTimeoutOrNull(12_000L) {
        while (app.settings.config.data.first().let { it.recoveryEnabled && it.recoveryAutoStartTermux }) {
            val health = withContext(Dispatchers.IO) { readHealth() }
            if (health?.sshReady == true) return@withTimeoutOrNull health
            delay(1_000L)
        }
        null
    }

    fun launchApp(context: Context, packageName: String): Intent? =
        context.packageManager.getLaunchIntentForPackage(packageName)

    fun startIntent(context: Context) = Intent(context, TermuxRecoveryActivity::class.java)

    fun triggerForJob(params: JobParameters) = when (params.jobId) {
        BOOT_JOB -> RecoveryTrigger.BOOT
        PERIODIC_JOB -> RecoveryTrigger.PERIODIC
        else -> RecoveryTrigger.entries.find { it.name == params.extras.getString("trigger") } ?: RecoveryTrigger.STARTUP
    }

    private fun statusOf(ready: Boolean?, installed: Boolean = true) = when {
        !installed -> RecoveryStatus.MISSING
        ready == true -> RecoveryStatus.READY
        ready == false -> RecoveryStatus.DOWN
        else -> RecoveryStatus.UNKNOWN
    }

    private fun shizukuReady(notifications: NotificationManager) {
        shizukuRetry.reset()
        loggedUnlockWait = false
        notifications.cancel(SHIZUKU_NOTICE)
    }

    suspend fun check(context: Context, jobId: Int, trigger: RecoveryTrigger) = checkLock.withLock {
        val app = context.applicationContext as ModsApplication
        val before = app.settings.config.data.first()
        if (!before.recoveryEnabled) return@withLock
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!isBootCheck(jobId) && scheduler.getPendingJob(BOOT_JOB) != null) return@withLock
        val notifications = context.getSystemService(NotificationManager::class.java)
        val termux = launchApp(context, TERMUX)
        val shizuku = launchApp(context, SHIZUKU)
        if (termux == null) {
            app.recoveryHistory.observe(trigger, RecoveryStatus.MISSING, statusOf(null, shizuku != null))
            notifications.cancel(TERMUX_NOTICE)
            notifications.cancel(SHIZUKU_NOTICE)
            return@withLock
        }
        var health = withContext(Dispatchers.IO) { readHealth() }
        var config = app.settings.config.data.first()
        if (!config.recoveryEnabled) return@withLock
        val checkTermux = trigger != RecoveryTrigger.WATCH ||
            (health?.shizukuReady == false && shizukuRetry.canTry(SystemClock.elapsedRealtime()))
        app.recoveryHistory.observe(trigger, statusOf(health?.sshReady), statusOf(health?.shizukuReady, shizuku != null))
        if (health?.sshReady == true || !config.recoveryAutoStartTermux) termuxStartAttempted = false
        if (checkTermux && health?.sshReady != true && config.recoveryAutoStartTermux && !termuxStartAttempted && startTermux(context)) {
            termuxStartAttempted = true
            app.recoveryHistory.record(RecoveryService.SSH, trigger, RecoveryEvent.START_REQUESTED)
            val restored = waitForTermux(app)
            if (restored != null) {
                health = restored
                termuxStartAttempted = false
                app.recoveryHistory.observe(trigger, RecoveryStatus.READY, statusOf(restored.shizukuReady, shizuku != null))
            }
            app.recoveryHistory.record(RecoveryService.SSH, trigger,
                if (restored != null) RecoveryEvent.STARTED else RecoveryEvent.START_UNCONFIRMED)
            config = app.settings.config.data.first()
            if (!config.recoveryEnabled) return@withLock
        }
        val onWifi = onWifi(context)
        if (health?.shizukuReady == true) shizukuReady(notifications)
        val needsShizuku = shizuku != null && onWifi && health?.shizukuReady == false
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        val waitingForUnlock = needsShizuku && config.recoveryAutoStartShizuku && keyguard.isKeyguardLocked
        if (waitingForUnlock && !loggedUnlockWait) {
            loggedUnlockWait = true
            app.recoveryHistory.record(RecoveryService.SHIZUKU, trigger, RecoveryEvent.WAITING_FOR_UNLOCK)
        }
        if (shizuku != null && needsShizuku && config.recoveryAutoStartShizuku && !waitingForUnlock &&
            shizukuRetry.canTry(SystemClock.elapsedRealtime())) {
            val started = ModsAccessibilityService.recoverShizuku(shizuku, {
                app.recoveryHistory.record(RecoveryService.SHIZUKU, trigger, RecoveryEvent.START_REQUESTED)
            }) {
                val latest = withContext(Dispatchers.IO) { readHealth() }
                if (latest != null) health = latest
                (latest?.shizukuReady == true).also { if (it) shizukuReady(notifications) }
            }
            if (started != null) {
                val restored = started || withContext(Dispatchers.IO) { readHealth() }?.let {
                    health = it
                    it.shizukuReady
                } == true
                app.recoveryHistory.record(RecoveryService.SHIZUKU, trigger,
                    if (restored) RecoveryEvent.STARTED else RecoveryEvent.START_UNCONFIRMED)
                if (restored) {
                    shizukuReady(notifications)
                    app.recoveryHistory.observe(trigger, statusOf(health?.sshReady), RecoveryStatus.READY)
                } else shizukuRetry.failed(SystemClock.elapsedRealtime())
            }
        }
        config = app.settings.config.data.first()
        if (!config.recoveryEnabled) return@withLock
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return@withLock

        notifications.createNotificationChannel(
            NotificationChannel(
                CHANNEL,
                context.getString(R.string.recovery__title),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                setSound(null, null)
                vibrationPattern = longArrayOf(0L, 1_200L)
                enableVibration(true)
            },
        )
        val alreadyPosted = activeReminderIds(notifications)
        if (health?.sshReady == true) {
            notifications.cancel(TERMUX_NOTICE)
        } else if (checkTermux) {
            val canStart = canStartTermux(context)
            post(
                context, notifications, TERMUX_NOTICE, R.string.recovery__termux_down,
                if (health == null) R.string.recovery__termux_unreachable else R.string.recovery__ssh_down,
                if (canStart) R.string.recovery__start_termux else R.string.recovery__open_termux,
                if (canStart) startIntent(context) else termux,
            )
            watchPostedReminders(context, justPosted = true)
            if (TERMUX_NOTICE !in alreadyPosted) app.recoveryHistory.record(RecoveryService.SSH, trigger, RecoveryEvent.REMINDER_POSTED)
        }

        // Missing health data cannot tell us whether Shizuku is stopped.
        val stillOnWifi = onWifi(context)
        if (shizuku == null || !stillOnWifi || health?.shizukuReady == true) {
            notifications.cancel(SHIZUKU_NOTICE)
        } else if (health?.shizukuReady == false &&
            shizukuRetry.shouldRemind(config.recoveryAutoStartShizuku && ModsAccessibilityService.canOfferShizukuRecovery()) &&
            SHIZUKU_NOTICE !in alreadyPosted
        ) {
            notifications.createNotificationChannel(
                NotificationChannel(SHIZUKU_CHANNEL, context.getString(R.string.recovery__shizuku_channel),
                    NotificationManager.IMPORTANCE_LOW).apply {
                    setSound(null, null)
                    enableVibration(false)
                },
            )
            post(context, notifications, SHIZUKU_NOTICE, R.string.recovery__shizuku_down,
                R.string.recovery__shizuku_details, R.string.recovery__open_shizuku, shizuku)
            shizukuRetry.reminded()
            watchPostedReminders(context, justPosted = true)
            app.recoveryHistory.record(RecoveryService.SHIZUKU, trigger, RecoveryEvent.REMINDER_POSTED)
        }
    }

    private fun post(
        context: Context,
        notifications: NotificationManager,
        id: Int,
        @StringRes title: Int,
        @StringRes detail: Int,
        @StringRes action: Int,
        intent: Intent,
    ) {
        val pending = PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_IMMUTABLE)
        val shizuku = id == SHIZUKU_NOTICE
        notifications.notify(
            id,
            NotificationCompat.Builder(context, if (shizuku) SHIZUKU_CHANNEL else CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_error)
                .setContentTitle(context.getString(title))
                .setContentText(context.getString(detail))
                .setContentIntent(pending)
                .addAction(0, context.getString(action), pending)
                .setOnlyAlertOnce(true)
                .setAutoCancel(shizuku)
                .apply { if (shizuku) setSilent(true) }
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .build(),
        )
    }

    private fun readHealth(): RecoveryHealth? = try {
        Socket().use { socket ->
            socket.connect(InetSocketAddress("127.0.0.1", HEALTH_PORT), 600)
            val deadline = android.os.SystemClock.elapsedRealtime() + 5_000L
            // Bound the response even if another local process occupies the port.
            val buffer = ByteArray(128)
            val input = socket.getInputStream()
            var length = 0
            while (length < buffer.size) {
                val remaining = deadline - android.os.SystemClock.elapsedRealtime()
                if (remaining <= 0L) break
                socket.soTimeout = remaining.toInt()
                val count = input.read(buffer, length, buffer.size - length)
                if (count < 0) break
                length += count
                if (buffer[length - 1] == 0.toByte()) {
                    return@use RecoveryHealth.parse(buffer.decodeToString(endIndex = length - 1))
                }
            }
            null
        }
    } catch (_: IOException) {
        null
    }
}

internal data class RecoveryHealth(val sshReady: Boolean, val shizukuReady: Boolean) {
    companion object {
        fun parse(response: String): RecoveryHealth? {
            val fields = response.split(' ')
            if (fields.size != 3 || fields[0] != "android-mods-health/1") return null
            if (fields[1] !in listOf("up", "down") || fields[2] !in listOf("up", "down")) return null
            return RecoveryHealth(sshReady = fields[1] == "up", shizukuReady = fields[2] == "up")
        }
    }
}

class RecoveryReminderJob : JobService() {
    private val running = mutableMapOf<Int, Job>()

    override fun onStartJob(params: JobParameters): Boolean {
        running[params.jobId] = CoroutineScope(Dispatchers.Main).launch {
            try {
                RecoveryReminders.check(applicationContext, params.jobId, RecoveryReminders.triggerForJob(params))
            } finally {
                ensureActive()
                running.remove(params.jobId)
                jobFinished(params, false)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running.remove(params.jobId)?.cancel()
        return RecoveryReminders.isBootCheck(params.jobId)
    }

    override fun onDestroy() {
        running.values.forEach { it.cancel() }
        running.clear()
        super.onDestroy()
    }
}
