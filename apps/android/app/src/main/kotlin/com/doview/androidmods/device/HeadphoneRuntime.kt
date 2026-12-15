package com.doview.androidmods.device

import android.Manifest
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.doview.androidmods.core.MediaOutput
import com.doview.androidmods.core.SpeakerGuard
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal class HeadphoneRuntime(private val context: Context) : AutoCloseable {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private val storage = context.getSharedPreferences("speaker-guard-mute", Context.MODE_PRIVATE)
    private var ownedMute = storage.getBoolean("owned", false)
    private var enabled = false
    private var policy = SpeakerGuard(ownedMute)
    private var overrideUntil = 0L
    private val state = MutableStateFlow("Checking media output…")
    val status = state.asStateFlow()
    private val usage = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
    private val settle = listOf(120L, 450L, 1_000L).map { delay -> delay to Runnable { reconcile() } }
    private val overrideEnded = Runnable { reconcile() }
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<AudioDeviceInfo>) { routeChanged() }
        override fun onAudioDevicesRemoved(removedDevices: Array<AudioDeviceInfo>) { routeChanged() }
    }
    private val playback = object : AudioManager.AudioPlaybackCallback() {
        override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>) { routeChanged() }
    }
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { routeChanged() }
    }

    fun start() {
        if (Build.VERSION.SDK_INT < 33 || enabled) return
        enabled = true
        audio.registerAudioDeviceCallback(devices, handler)
        audio.registerAudioPlaybackCallback(playback, handler)
        ContextCompat.registerReceiver(context, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED)
        reconcile()
    }

    fun routeChanged() {
        if (!enabled) return
        reconcile()
        // Device callbacks can precede AudioPolicy selecting the new media device.
        settle.forEach { (delay, task) ->
            handler.removeCallbacks(task)
            handler.postDelayed(task, delay)
        }
    }

    fun allowSpeaker() {
        if (!enabled) return
        overrideUntil = SystemClock.elapsedRealtime() + 15 * 60_000L
        policy.useSpeakerUntil(overrideUntil)
        releaseMute()
        handler.removeCallbacks(overrideEnded)
        handler.postDelayed(overrideEnded, 15 * 60_000L)
        reconcile()
    }

    private fun reconcile() {
        if (!enabled || Build.VERSION.SDK_INT < 33) return
        val route = readRoute()
        val now = SystemClock.elapsedRealtime()
        if (overrideUntil != 0L && now >= overrideUntil) {
            overrideUntil = 0L
        }
        if (ownedMute && !audio.isStreamMute(AudioManager.STREAM_MUSIC)) {
            ownMute(false)
            policy.releaseCurrentFallback()
        }
        val shouldMute = policy.update(route, now)
        when (shouldMute) {
            true -> if (!audio.isStreamMute(AudioManager.STREAM_MUSIC)) {
                if (adjust(AudioManager.ADJUST_MUTE) && audio.isStreamMute(AudioManager.STREAM_MUSIC)) ownMute(true)
            }
            false -> releaseMute()
            null -> Unit
        }
        state.value = when {
            overrideUntil > now -> "Speaker allowed for up to 15 minutes"
            ownedMute -> "Media muted after headphones disconnected"
            route == MediaOutput.HEADPHONES -> "Headphones connected"
            route == MediaOutput.UNKNOWN -> "Media output could not be verified"
            route == MediaOutput.OTHER -> "Other media output"
            shouldMute == true -> if (audio.isStreamMute(AudioManager.STREAM_MUSIC)) "Media was already muted" else "Couldn’t mute speaker media"
            else -> "Watching for headphone disconnects"
        }
    }

    @RequiresApi(33)
    private fun readRoute(): MediaOutput {
        val outputs = runCatching { audio.getAudioDevicesForAttributes(usage) }.getOrNull().orEmpty()
        if (outputs.isEmpty()) return MediaOutput.UNKNOWN
        val classes = outputs.map { device ->
            when (device.type) {
                AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE -> MediaOutput.SPEAKER
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID ->
                    MediaOutput.HEADPHONES
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> if (isClassicHeadset(device)) MediaOutput.HEADPHONES else MediaOutput.OTHER
                else -> MediaOutput.OTHER
            }
        }.distinct()
        return classes.singleOrNull() ?: MediaOutput.OTHER
    }

    @RequiresApi(31)
    private fun isClassicHeadset(device: AudioDeviceInfo): Boolean {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) return false
        val type = runCatching {
            context.getSystemService(BluetoothManager::class.java)?.adapter?.getRemoteDevice(device.address)
                ?.bluetoothClass?.deviceClass
        }.getOrNull()
        return type == BluetoothClass.Device.AUDIO_VIDEO_HEADPHONES || type == BluetoothClass.Device.AUDIO_VIDEO_WEARABLE_HEADSET
    }

    private fun ownMute(owned: Boolean) {
        ownedMute = owned
        storage.edit().putBoolean("owned", owned).apply()
    }

    private fun adjust(direction: Int): Boolean = runCatching {
        audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, 0)
    }.isSuccess

    private fun releaseMute() {
        if (ownedMute && (!audio.isStreamMute(AudioManager.STREAM_MUSIC) || adjust(AudioManager.ADJUST_UNMUTE))) {
            ownMute(false)
        }
    }

    override fun close() {
        if (enabled) {
            enabled = false
            audio.unregisterAudioDeviceCallback(devices)
            audio.unregisterAudioPlaybackCallback(playback)
            context.unregisterReceiver(noisy)
            settle.forEach { (_, task) -> handler.removeCallbacks(task) }
            handler.removeCallbacks(overrideEnded)
        }
        releaseMute()
        overrideUntil = 0L
        policy = SpeakerGuard(ownedMute)
        state.value = "Disabled"
    }
}
