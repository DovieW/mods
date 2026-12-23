package com.doview.androidmods.bluetooth

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.app.FlorisAppActivity
import java.io.FilterInputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.security.SecureRandom
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withTimeoutOrNull

internal val handoffOperations = Mutex()
internal const val HANDOFF_PORT = 7335
internal fun Context.handoffPrefs() = getSharedPreferences("bluetooth-handoff-private", Context.MODE_PRIVATE)
internal fun newHandoffToken(): String = ByteArray(32).also(SecureRandom()::nextBytes)
    .joinToString("") { "%02x".format(it) }

private fun InetAddress.isTailnetV4(): Boolean = this is Inet4Address &&
    address[0].toInt() == 100 && (address[1].toInt() and 0xff) in 64..127

class HandoffService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var video: VideoEarphones? = null
    private val operations = handoffOperations
    private val clientSlots = Semaphore(4)
    private val prefs by lazy { handoffPrefs() }
    private val adapter by lazy { getSystemService(BluetoothManager::class.java).adapter }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            status.value = "Allow Nearby devices before starting the listener"
            stopSelf()
            return START_NOT_STICKY
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("bluetooth-handoff", "Bluetooth handoff", NotificationManager.IMPORTANCE_LOW))
        val settings = PendingIntent.getActivity(this, 0, Intent(this, FlorisAppActivity::class.java)
            .putExtra("screen", "bluetooth-handoff"), PendingIntent.FLAG_IMMUTABLE)
        startForeground(7335, Notification.Builder(this, "bluetooth-handoff")
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("Bluetooth audio handoff").setContentIntent(settings).setOngoing(true).build())
        if (!running) {
            video = VideoEarphones(this).also { it.start() }
            running = true
            scope.launch { supervise() }
        }
        return START_STICKY
    }

    private fun vpnAddress(): InetAddress? {
        val network = getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        return network.allNetworks.asSequence()
            .filter { network.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
            .flatMap { network.getLinkProperties(it)?.linkAddresses.orEmpty().asSequence() }
            .map { it.address }.filter { it.isTailnetV4() }.distinct().singleOrNull()
    }

    private suspend fun supervise() {
        try {
            mods.config.filterNotNull().first()
            while (scope.isActive) {
                restoreIfDue()
                val enabled = mods.config.value?.bluetoothHandoffEnabled == true
                if (!enabled && !prefs.contains(RESTORE)) return
                val bind = vpnAddress()
                val token = prefs.getString("token", null)
                if (enabled && bind != null && token != null) {
                    try { listen(bind, token) }
                    catch (_: IOException) { status.value = "Could not bind the tailnet listener" }
                } else {
                    status.value = if (enabled) "Waiting for Tailscale and setup" else "Restoring Bluetooth"
                }
                delay(850)
            }
        } finally {
            stopSelf()
        }
    }

    private suspend fun listen(address: InetAddress, token: String) = ServerSocket().use { server ->
        server.reuseAddress = true
        server.bind(InetSocketAddress(address, HANDOFF_PORT), 4)
        server.soTimeout = 750
        status.value = "Listening on TCP $HANDOFF_PORT"
        val http = HandoffHttp(token)
        while (scope.isActive && mods.config.value?.bluetoothHandoffEnabled == true &&
            prefs.getString("token", null) == token && vpnAddress() == address) {
            restoreIfDue()
            val client = try { server.accept() } catch (_: SocketTimeoutException) { continue }
            if (!client.inetAddress.isTailnetV4() || !clientSlots.tryAcquire()) {
                client.close()
                continue
            }
            scope.launch {
                try { client.use { serve(it, http) } }
                finally { clientSlots.release() }
            }
        }
    }

    private suspend fun serve(client: java.net.Socket, http: HandoffHttp) {
        client.soTimeout = 700
        val deadline = SystemClock.elapsedRealtime() + 1_200
        val input = object : FilterInputStream(client.getInputStream().buffered()) {
            override fun read(): Int {
                if (SystemClock.elapsedRealtime() >= deadline) throw SocketTimeoutException()
                return super.read()
            }
            override fun read(bytes: ByteArray, offset: Int, count: Int): Int {
                if (SystemClock.elapsedRealtime() >= deadline) throw SocketTimeoutException()
                return super.read(bytes, offset, count)
            }
        }
        try {
            val reply = http.handle(input) { action, device ->
                if (!operations.tryLock()) return@handle HandoffReply(409, "handoff_busy")
                try {
                    if (mods.config.value?.bluetoothHandoffEnabled != true) return@handle HandoffReply(503, "disabled")
                    val result = withTimeoutOrNull(9_500) { operate(action, device) }
                        ?: HandoffReply(504, "unconfirmed")
                    Log.i("BluetoothHandoff", "${action.command} ${result.code} ${result.state}")
                    result
                } catch (_: SecurityException) {
                    HandoffReply(503, "permissions_unavailable")
                } finally {
                    operations.unlock()
                }
            }
            reply.send(client.getOutputStream())
        } catch (_: IOException) {
            // A timeout or a closed client cannot change radio ownership.
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private suspend fun operate(action: HandoffAction, device: String): HandoffReply {
        if (checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(HandoffBridge.PERMISSION) != PackageManager.PERMISSION_GRANTED || adapter == null) {
            return HandoffReply(503, "permissions_unavailable")
        }
        val radio = adapter ?: return HandoffReply(503, "unavailable")
        if (radio.state != BluetoothAdapter.STATE_ON) {
            return if (action == HandoffAction.RELEASE && radio.state == BluetoothAdapter.STATE_OFF &&
                prefs.getString("paused-device", null) == device && prefs.contains(RESTORE))
                HandoffReply(200, "disconnected") else HandoffReply(409, "radio_unavailable")
        }
        if (action == HandoffAction.VIDEO_TARGET || action == HandoffAction.VIDEO_RELEASE) {
            if (prefs.contains(RESTORE)) return HandoffReply(409, "radio_pause_in_progress")
            val current = video?.target(radio) ?: return HandoffReply(409, "no_video_target")
            if (action == HandoffAction.VIDEO_TARGET) return HandoffReply(200, "available", current)
            if (current != device) return HandoffReply(409, "target_changed")
        }
        if (radio.bondedDevices.none { it.address == device }) return HandoffReply(200, "not_paired")
        val startedAt = SystemClock.elapsedRealtime()
        val result = HandoffBridge.run(this, action.command, device)
        return when (result) {
            "connected" -> HandoffReply(200, "connected")
            "disconnected" -> HandoffReply(200, "disconnected")
            "not_paired" -> HandoffReply(200, "not_paired")
            "not_audio" -> HandoffReply(422, "not_audio")
            "unconfirmed" -> HandoffReply(504, "unconfirmed")
            "unavailable" -> if (action == HandoffAction.RELEASE && prefs.getBoolean("allow-pause", false) &&
                SystemClock.elapsedRealtime() - startedAt < 2800) pause(device)
                else HandoffReply(503, "targeted_control_unavailable")
            else -> HandoffReply(503, "bridge_unavailable")
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private suspend fun pause(device: String): HandoffReply {
        if (prefs.contains(RESTORE)) return HandoffReply(409, "radio_pause_in_progress")
        val radio = adapter ?: return HandoffReply(503, "unavailable")
        if (HandoffBridge.run(this, "paired", device, timeoutMillis = 1_800) != "paired" || radio.state != BluetoothAdapter.STATE_ON) {
            return HandoffReply(503, "audio_device_unverified")
        }
        val paused = kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
            if (HandoffBridge.run(this@HandoffService, "radio-off", timeoutMillis = 1_800) != "ok" ||
                !waitRadio(BluetoothAdapter.STATE_OFF, 2000)) return@withContext false
            if (prefs.edit().putLong(RESTORE, System.currentTimeMillis() + 30_000)
                    .putString("paused-device", device).commit()) return@withContext true
            HandoffBridge.run(this@HandoffService, "radio-on", timeoutMillis = 1_800)
            false
        }
        return if (paused) HandoffReply(200, "disconnected") else HandoffReply(504, "pause_unconfirmed")
    }

    @android.annotation.SuppressLint("MissingPermission")
    private suspend fun restoreIfDue() {
        val deadline = prefs.getLong(RESTORE, Long.MAX_VALUE)
        if (System.currentTimeMillis() < deadline) return
        val radio = adapter ?: return
        if (!operations.tryLock()) return
        val restored = try {
            radio.state == BluetoothAdapter.STATE_ON ||
                radio.state == BluetoothAdapter.STATE_OFF &&
                HandoffBridge.run(this, "radio-on") == "ok" && waitRadio(BluetoothAdapter.STATE_ON, 3000)
        } catch (_: SecurityException) { false }
        finally { operations.unlock() }
        if (restored) {
            prefs.edit().remove(RESTORE).remove("paused-device").commit()
            Log.i("BluetoothHandoff", "radio restore confirmed")
        } else {
            prefs.edit().putLong(RESTORE, System.currentTimeMillis() + 5_000).commit()
            Log.w("BluetoothHandoff", "radio restore pending")
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private suspend fun waitRadio(wanted: Int, timeout: Long): Boolean = withTimeoutOrNull(timeout) {
        while (adapter?.state != wanted) delay(100)
        true
    } == true

    override fun onDestroy() {
        video?.stop()
        video = null
        running = false
        scope.cancel()
        status.value = "Listener stopped"
        super.onDestroy()
    }

    internal companion object {
        @Volatile var running = false
            private set
        const val RESTORE = "restore-at"
        val status = MutableStateFlow("Listener stopped")
    }
}
