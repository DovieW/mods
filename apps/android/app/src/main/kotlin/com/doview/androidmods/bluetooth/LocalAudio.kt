package com.doview.androidmods.bluetooth

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaRouter2
import android.os.Build
import android.provider.Settings
import com.doview.actions.ActionFailure
import kotlinx.coroutines.*

internal data class PairedAudio(val address: String, val label: String)

internal fun Context.nearbyAllowed() = Build.VERSION.SDK_INT < 31 ||
    checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

@SuppressLint("MissingPermission")
internal fun Context.pairedAudio(): List<PairedAudio> {
    if (!nearbyAllowed()) return emptyList()
    val radio = getSystemService(BluetoothManager::class.java)?.adapter ?: return emptyList()
    return radio.bondedDevices.filter { device ->
        device.bluetoothClass?.majorDeviceClass == BluetoothClass.Device.Major.AUDIO_VIDEO ||
            device.uuids?.any { it.toString().take(8) in setOf("00001108", "0000110b", "0000111e",
                "0000184e", "00001850", "0000fdf0") } == true
    }.map { device ->
        val transport = when (device.type) {
            BluetoothDevice.DEVICE_TYPE_CLASSIC -> "Classic"
            BluetoothDevice.DEVICE_TYPE_DUAL -> "Dual"
            else -> "LE"
        }
        PairedAudio(device.address, "${device.name ?: "Audio device"} · $transport · …${device.address.takeLast(5)}")
    }.sortedBy { it.label }
}

/** No receiver, remote token or service is required to run locally. */
@SuppressLint("MissingPermission")
internal class LocalAudio(private val activity: Activity) {
    private val app = activity.applicationContext
    private val radio get() = app.getSystemService(BluetoothManager::class.java)?.adapter
        ?: throw ActionFailure("no-bluetooth")

    suspend fun <T> exclusive(block: suspend LocalAudio.() -> T): T {
        if (!app.nearbyAllowed()) throw ActionFailure("nearby-devices")
        if (!handoffOperations.tryLock()) throw ActionFailure("handoff-busy")
        try {
            if (app.handoffPrefs().contains(HandoffService.RESTORE)) throw ActionFailure("radio-paused")
            return block()
        } finally { handoffOperations.unlock() }
    }

    private suspend fun helper(command: String, address: String? = null, timeout: Long = 8500L): String? {
        if (app.checkSelfPermission(HandoffBridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) return null
        return HandoffBridge.run(app, command, address, timeout)
    }

    suspend fun ensureEnabled() {
        if (radio.isEnabled) return
        if (helper("radio-on", timeout = 1800) != null && await(2300) { radio.isEnabled }) return
        if (!radio.isEnabled) {
            withContext(Dispatchers.Main) { activity.startActivity(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)) }
            if (!await(9000) { radio.isEnabled }) throw ActionFailure("bluetooth-off")
        }
    }

    private suspend fun await(ms: Long, check: suspend () -> Boolean) = withTimeoutOrNull(ms) {
        while (!check()) delay(150)
        true
    } == true

    private fun device(address: String): BluetoothDevice {
        if (!radio.isEnabled) throw ActionFailure("bluetooth-off")
        if (!BluetoothAdapter.checkBluetoothAddress(address) || app.pairedAudio().none { it.address == address })
            throw ActionFailure("pair-again")
        return radio.getRemoteDevice(address)
    }

    // Open proxies only for the duration of an inspection. Even late callbacks must release their proxy.
    private suspend fun profile(target: BluetoothDevice, type: Int): Boolean? {
        val response = CompletableDeferred<Boolean?>()
        val accepted = radio.getProfileProxy(app, object : BluetoothProfile.ServiceListener {
            override fun onServiceConnected(profile: Int, proxy: BluetoothProfile) {
                try {
                    response.complete(proxy.getConnectionState(target) == BluetoothProfile.STATE_CONNECTED)
                } catch (_: SecurityException) {
                    response.completeExceptionally(ActionFailure("nearby-devices"))
                } catch (_: RuntimeException) {
                    response.complete(null)
                } finally { runCatching { radio.closeProfileProxy(profile, proxy) } }
            }
            override fun onServiceDisconnected(profile: Int) { response.complete(null) }
        }, type)
        return if (accepted) withTimeoutOrNull(850) { response.await() } else null
    }

    private suspend fun mediaConnected(target: BluetoothDevice): Boolean? = coroutineScope {
        val checks = mutableListOf(async { profile(target, BluetoothProfile.A2DP) })
        if (Build.VERSION.SDK_INT >= 33 && radio.isLeAudioSupported == BluetoothStatusCodes.SUCCESS)
            checks += async { profile(target, BluetoothProfile.LE_AUDIO) }
        val status = checks.awaitAll()
        when {
            true in status -> true
            null in status -> null
            else -> false
        }
    }

    suspend fun connected(address: String) = mediaConnected(device(address)) ?: throw ActionFailure("check-profile")

    suspend fun connect(address: String): Boolean {
        val target = device(address)
        if (mediaConnected(target) == true) return true
        if (helper("probe", timeout = 1700) != "privileged") return false
        val result = helper("connect", address, 7800)
        if (result !in setOf("connected", "unconfirmed", "ok")) return mediaConnected(target) == true
        return await(2850) { mediaConnected(target) == true }
    }

    suspend fun disconnect(address: String) {
        if (!connected(address)) return
        if (helper("release", address) != "disconnected" || !await(2700) { !connected(address) })
            throw ActionFailure("check-bluetooth")
    }

    fun selected(address: String): Boolean {
        device(address)
        return routed(address)
    }

    private fun routed(address: String): Boolean {
        if (Build.VERSION.SDK_INT < 33) return false
        val usage = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
        val outputs = app.getSystemService(AudioManager::class.java).getAudioDevicesForAttributes(usage)
        return outputs.isNotEmpty() && outputs.all {
            it.type in setOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET,
                AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_HEARING_AID) &&
                it.address.equals(address, ignoreCase = true)
        }
    }

    suspend fun select(address: String) {
        if (connected(address)) {
            if (await(750) { routed(address) }) return
            if (helper("select", address, 2400) == "requested" && await(2400) { routed(address) }) return
        }
        picker()
        throw ActionFailure("choose-output")
    }

    suspend fun picker() = withContext(Dispatchers.Main) {
        val shown = Build.VERSION.SDK_INT >= 34 &&
            runCatching { MediaRouter2.getInstance(activity).showSystemOutputSwitcher() }.getOrDefault(false)
        if (!shown) activity.startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
    }
}
