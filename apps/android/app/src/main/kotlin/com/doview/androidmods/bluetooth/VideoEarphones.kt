package com.doview.androidmods.bluetooth

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import androidx.core.content.ContextCompat

internal const val VIDEO_EARPHONES = "video-earphones"

// Connection events establish order. A paired-device list has no chronology.
// Keep only in-memory ordering while the opted-in listener is running.
internal class EarphoneOrder {
    private val order = linkedSetOf<String>()

    @Synchronized fun change(address: String, connected: Boolean) {
        order.remove(address)
        if (connected) order.add(address)
    }

    @Synchronized fun newest(current: Set<String>): String? =
        current.singleOrNull() ?: order.lastOrNull { it in current }

    @Synchronized fun clear() = order.clear()
}

@SuppressLint("MissingPermission")
internal class VideoEarphones(private val context: Context) : BroadcastReceiver(),
    SharedPreferences.OnSharedPreferenceChangeListener {
    private val prefs = context.handoffPrefs()
    private val order = EarphoneOrder()
    @Volatile private var watching = false

    fun start() {
        prefs.registerOnSharedPreferenceChangeListener(this)
        observe(prefs.getBoolean(VIDEO_EARPHONES, false))
    }

    override fun onSharedPreferenceChanged(prefs: SharedPreferences, key: String?) {
        if (key == null || key == VIDEO_EARPHONES) observe(prefs.getBoolean(VIDEO_EARPHONES, false))
    }

    fun stop() {
        prefs.unregisterOnSharedPreferenceChangeListener(this)
        observe(false)
    }

    private fun observe(enabled: Boolean) {
        if (enabled == watching) return
        if (enabled) {
            // The system Bluetooth process sends this protected broadcast.
            ContextCompat.registerReceiver(context, this, IntentFilter().apply {
                addAction(BluetoothDevice.ACTION_ACL_CONNECTED)
                addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            },
                ContextCompat.RECEIVER_EXPORTED)
            watching = true
        } else {
            watching = false
            context.unregisterReceiver(this)
            order.clear()
        }
    }

    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        if (!watching) return
        val device = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE) ?: return
        when (intent.action) {
            BluetoothDevice.ACTION_ACL_CONNECTED -> order.change(device.address, true)
            BluetoothDevice.ACTION_ACL_DISCONNECTED -> order.change(device.address, false)
        }
    }

    fun target(adapter: BluetoothAdapter): String? {
        if (Build.VERSION.SDK_INT < 31) return null
        if (!watching || !prefs.getBoolean(VIDEO_EARPHONES, false)) return null
        val audio = context.getSystemService(AudioManager::class.java)
        if (audio.mode != AudioManager.MODE_NORMAL || audio.activeRecordingConfigurations.isNotEmpty() ||
            audio.isMusicActive || audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return null
        val outputs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val bonded = adapter.bondedDevices.associateBy { it.address }
        val current = outputs.mapNotNull { output ->
            val address = output.address.uppercase()
            val device = bonded[address] ?: return@mapNotNull null
            when (output.type) {
                AudioDeviceInfo.TYPE_BLE_HEADSET -> address
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> when (device.bluetoothClass?.deviceClass) {
                    BluetoothClass.Device.AUDIO_VIDEO_HEADPHONES,
                    BluetoothClass.Device.AUDIO_VIDEO_WEARABLE_HEADSET,
                    BluetoothClass.Device.AUDIO_VIDEO_HANDSFREE -> address
                    else -> null
                }
                else -> null
            }
        }.toSet()
        return order.newest(current)
    }
}
