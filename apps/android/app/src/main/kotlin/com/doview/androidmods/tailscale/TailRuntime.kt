package com.doview.androidmods.tailscale

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import com.doview.androidmods.ModsApplication
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import java.net.Inet4Address
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json

internal const val TAIL_PACKAGE = "com.tailscale.ipn"
private const val CHECK_JOB = 24776
private const val RECORD = "timers"
private val receiver = ComponentName(TAIL_PACKAGE, "$TAIL_PACKAGE.IPNReceiver")

internal data class TailStatus(val timers: TailTimers = TailTimers(), val vpn: VpnState = VpnState.UNAVAILABLE,
    val exitMessage: String = "")

internal class TailRuntime(private val app: ModsApplication) {
    private val prefs by lazy { app.getSharedPreferences("tail-timers", Context.MODE_PRIVATE) }
    private val network = app.getSystemService(ConnectivityManager::class.java)
    private val alarms = app.getSystemService(AlarmManager::class.java)
    private val jobs = app.getSystemService(JobScheduler::class.java)
    private val lock = Mutex()
    private val notifications = TailNotifications(app)
    val status = MutableStateFlow(TailStatus())
    private var watching = false
    private var pending: Job? = null
    private val callback = observer()
    private val defaultCallback = observer()
    private fun observer() = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = changed()
        override fun onLost(network: Network) = changed()
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = changed()
    }

    private fun changed() {
        app.appScope.launch {
            pending?.cancel()
            pending = launch {
                delay(1_500)
                refresh()
            }
        }
    }

    private fun watch(enabled: Boolean) {
        if (enabled == watching) return
        if (enabled) {
            val request = NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).addTransportType(NetworkCapabilities.TRANSPORT_VPN).build()
            network.registerNetworkCallback(request, callback)
            network.registerDefaultNetworkCallback(defaultCallback)
        } else {
            network.unregisterNetworkCallback(callback)
            network.unregisterNetworkCallback(defaultCallback)
        }
        watching = enabled
    }

    private fun installed() = runCatching {
        val info = app.packageManager.getReceiverInfo(receiver, 0)
        info.enabled && info.exported && info.applicationInfo.enabled
    }.getOrDefault(false)

    @Suppress("DEPRECATION")
    private fun observe(): VpnState {
        if (!installed()) return VpnState.UNAVAILABLE
        val vpns = network.allNetworks.filter { network.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
        if (vpns.isEmpty()) return VpnState.DOWN
        val address = vpns.singleOrNull()?.let { network.getLinkProperties(it) }?.linkAddresses.orEmpty()
        return if (address.any { link ->
            val ip = link.address
            ip is Inet4Address && ip.address[0].toInt() == 100 && (ip.address[1].toInt() and 192) == 64
        }) VpnState.CONNECTED else VpnState.OTHER
    }

    private fun alarm(due: Long?) {
        val signal = PendingIntent.getBroadcast(app, 0, Intent(app, TailReceiver::class.java), PendingIntent.FLAG_IMMUTABLE)
        if (due == null) {
            alarms.cancel(signal)
            return
        }
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            try {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due, signal)
                return
            } catch (_: SecurityException) { /* Access can be revoked while scheduling. */ }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, due, signal)
    }

    private fun reconcileJob(active: Boolean) {
        if (!active) jobs.cancel(CHECK_JOB)
        else if (jobs.getPendingJob(CHECK_JOB) == null) {
            jobs.schedule(JobInfo.Builder(CHECK_JOB, ComponentName(app, TailJob::class.java))
                .setPeriodic(15 * 60_000L).setPersisted(true).build())
        }
    }

    private fun request(connect: Boolean, lan: Boolean = false): Boolean = runCatching {
        val action = if (connect) "CONNECT_VPN" else "USE_EXIT_NODE"
        val intent = Intent("$TAIL_PACKAGE.$action").setComponent(receiver)
        if (!connect) intent.putExtra("exitNode", "").putExtra("allowLanAccess", lan)
        app.sendBroadcast(intent)
    }.isSuccess

    fun submit(command: TailCommand) {
        app.appScope.launch { refresh(command) }
    }

    suspend fun refresh(command: TailCommand = TailCommand()): Unit = withContext(Dispatchers.IO) {
        lock.withLock {
            val settings = withTimeoutOrNull(4_000) { app.config.filterNotNull().first() }?.tailscale ?: return@withLock
            val stored = prefs.getString(RECORD, null)
            if (!settings.enabled && stored == null && !watching) return@withLock
            val old = stored?.let { runCatching { Json.decodeFromString<TailTimers>(it) }.getOrNull() } ?: TailTimers()
            val now = System.currentTimeMillis()
            val vpn = if (settings.enabled) observe() else VpnState.UNAVAILABLE
            val online = network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
            val result = old.advance(settings, vpn, online && notifications.allowed(), now, command)
            val next = result.timers
            val encoded = if (settings.enabled) Json.encodeToString(TailTimers.serializer(), next) else null
            if (stored != encoded && !prefs.edit().putString(RECORD, encoded).commit()) return@withLock
            val active = settings.enabled && (settings.reconnect || next.exitAt != 0L)
            watch(settings.enabled && settings.reconnect)
            reconcileJob(active)
            val due = listOf(next.reconnectAt, next.exitAt).filter { it > now }.minOrNull()
            alarm(due)
            var message = status.value.exitMessage
            if (result.clear) {
                message = if (request(false, next.lan)) "Requested exit node removal. Check Tailscale to confirm."
                    else "Could not request exit node removal. Open Tailscale."
            } else if (next.exitAt != 0L || !settings.enabled) message = ""
            if (result.connect) request(true)
            val value = TailStatus(next, vpn, message)
            status.value = value
            notifications.update(value, now)
        }
    }
}

class TailReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val result = goAsync()
        context.mods.appScope.launch {
            try {
                val action = TailAction.entries.find { it.name == intent.action } ?: TailAction.CHECK
                val token = intent.getLongExtra("token", 0)
                if (action == TailAction.CHECK || token > 0) context.mods.tailTimers.refresh(TailCommand(action, token = token))
            } finally { result.finish() }
        }
    }
}

class TailJob : JobService() {
    private var job: Job? = null
    override fun onStartJob(params: JobParameters): Boolean {
        job = mods.appScope.launch {
            mods.tailTimers.refresh()
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean {
        job?.cancel()
        return false
    }
}
