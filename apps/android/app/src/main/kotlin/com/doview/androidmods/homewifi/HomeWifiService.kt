package com.doview.androidmods.homewifi

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.doview.androidmods.core.ModId
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.app.FlorisAppActivity
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

private const val CHANNEL = "home-wifi-handoff"
private const val NOTIFICATION = 8744

internal fun Context.homeWifiEndpoint(): String? = getString(R.string.mods_home_wifi_host)
    .takeIf(String::isNotBlank)?.let { "http://$it:8744/v1/wifi/home" }

@RequiresApi(31)
internal fun Context.canReadHomeWifi(): Boolean =
    checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
        getSystemService(LocationManager::class.java).isLocationEnabled

class HomeWifiService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
    private var listener: ConnectivityManager.NetworkCallback? = null
    private var watchedSsid: String? = null
    private var request: Job? = null
    private var locationChanges: BroadcastReceiver? = null
    private val client = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .followRedirects(false)
        .retryOnConnectionFailure(false)
        .callTimeout(4, TimeUnit.SECONDS)
        .build()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val restart = if (hasHomeWifiBackgroundLocation()) START_STICKY else START_NOT_STICKY
        if (running.value) return restart
        val endpoint = homeWifiEndpoint()
        if (Build.VERSION.SDK_INT < 31 || endpoint == null || !canReadHomeWifi()) {
            stopSelf()
            return START_NOT_STICKY
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Home Wi-Fi Handoff", NotificationManager.IMPORTANCE_LOW))
        val openSettings = PendingIntent.getActivity(
            this, NOTIFICATION, Intent(this, FlorisAppActivity::class.java)
                .putExtra("screen", ModId.HOME_WIFI_HANDOFF.id), PendingIntent.FLAG_IMMUTABLE,
        )
        try {
            startForeground(
                NOTIFICATION,
                Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.mods_icon_remote)
                    .setContentTitle("Home Wi-Fi Handoff").setContentText("Watching for your home Wi-Fi")
                    .setContentIntent(openSettings).setOngoing(true).build(),
            )
        } catch (_: SecurityException) {
            stopSelf()
            return START_NOT_STICKY
        }
        running.value = true
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == LocationManager.MODE_CHANGED_ACTION) refreshWatch(endpoint)
            }
        }
        ContextCompat.registerReceiver(
            this, receiver, IntentFilter(LocationManager.MODE_CHANGED_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        locationChanges = receiver
        scope.launch {
            if (withTimeoutOrNull(5_000L) { mods.config.filterNotNull().first() } == null) {
                stopSelf()
                return@launch
            }
            mods.config.collect {
                refreshWatch(endpoint)
            }
        }
        return restart
    }

    @RequiresApi(31)
    private fun refreshWatch(endpoint: String) {
        val config = mods.config.value ?: return
        if (!config.homeWifiHandoffEnabled || config.homeWifiSsid.isBlank()) {
            stopWatching()
            stopSelf()
        } else if (!canReadHomeWifi()) {
            stopWatching()
            status.value = "Waiting for Location"
        } else if (watchedSsid != config.homeWifiSsid) {
            stopWatching()
            status.value = "Watching for home Wi-Fi"
            try {
                watch(config.homeWifiSsid, endpoint)
                watchedSsid = config.homeWifiSsid
            } catch (_: SecurityException) {
                status.value = "Waiting for Location"
            }
        }
    }

    private fun stopWatching() {
        request?.cancel()
        request = null
        listener?.let(connectivity::unregisterNetworkCallback)
        listener = null
        watchedSsid = null
    }

    @RequiresApi(31)
    private fun watch(ssid: String, endpoint: String) {
        val joins = HomeWifiJoin<Network>(ssid)
        val callback = object : ConnectivityManager.NetworkCallback(
            ConnectivityManager.NetworkCallback.FLAG_INCLUDE_LOCATION_INFO,
        ) {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                if (listener !== this) return
                val name = (capabilities.transportInfo as? WifiInfo)?.ssid?.removeSurrounding("\"")
                if (!canReadHomeWifi()) {
                    onLost(network)
                } else if (name == null || name == "<unknown ssid>") {
                    return
                } else if (name != ssid) {
                    onLost(network)
                } else if (joins.joined(network, ssid)) {
                    request?.cancel()
                    request = scope.launch { hint(ssid, endpoint) }
                }
            }

            override fun onLost(network: Network) {
                if (listener !== this) return
                if (joins.left(network)) {
                    request?.cancel()
                    status.value = "Watching for home Wi-Fi"
                }
            }
        }
        connectivity.registerNetworkCallback(
            NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
            callback, Handler(Looper.getMainLooper()),
        )
        listener = callback
    }

    @RequiresApi(31)
    private suspend fun hint(ssid: String, endpoint: String) {
        val outgoing = Request.Builder().url(endpoint).post(ByteArray(0).toRequestBody()).build()
        status.value = "Contacting the laptop over Tailscale"
        val response = retryHomeHint(
            wait = { delay(it) },
            canSend = {
                val config = mods.config.value
                canReadHomeWifi() && config?.homeWifiHandoffEnabled == true && config.homeWifiSsid == ssid
            },
            send = { tailnet()?.let { send(it, outgoing) } ?: HomeHintResult.Retry },
        ) ?: return
        status.value = when (response) {
            HomeHintResult.Accepted -> "Laptop acknowledged the request"
            HomeHintResult.Rejected -> "Laptop declined the request. Check its Home Wi-Fi Handoff settings."
            HomeHintResult.Retry -> "Laptop unreachable on this join"
        }
    }

    @Suppress("DEPRECATION")
    private fun tailnet(): Network? = connectivity.allNetworks.singleOrNull { network ->
        connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true &&
            connectivity.getLinkProperties(network)?.linkAddresses.orEmpty().any { it.address.isTailnetV4() }
    }

    private fun InetAddress.isTailnetV4(): Boolean = this is Inet4Address &&
        address[0].toInt() == 100 && (address[1].toInt() and 0xff) in 64..127

    private suspend fun send(vpn: Network, request: Request): HomeHintResult =
        suspendCancellableCoroutine { result ->
            val call = client.newBuilder().socketFactory(vpn.socketFactory)
                .dns { host -> vpn.getAllByName(host).filter { it.isTailnetV4() } }
                .build().newCall(request)
            result.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    result.resume(HomeHintResult.Retry)
                }

                override fun onResponse(call: Call, response: Response) {
                    response.use { result.resume(homeHintResult(it.code)) }
                }
            })
        }

    override fun onDestroy() {
        stopWatching()
        locationChanges?.let(::unregisterReceiver)
        scope.cancel()
        running.value = false
        status.value = "Stopped"
        super.onDestroy()
    }

    companion object {
        internal val status = MutableStateFlow("Stopped")
        internal val running = MutableStateFlow(false)
    }
}
