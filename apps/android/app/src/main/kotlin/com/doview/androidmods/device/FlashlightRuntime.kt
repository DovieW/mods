package com.doview.androidmods.device

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.doview.androidmods.mods
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal class FlashlightRuntime(private val context: Context) : AutoCloseable {
    private val camera = context.getSystemService(CameraManager::class.java)
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private val state = MutableStateFlow("Waiting for flashlight access")
    val status = state.asStateFlow()
    private var rearTorch: String? = null
    private var observing = false
    private var timeoutSeconds = 60
    private var startedAt = 0L
    private var turnedOff = false
    private var alarm: PendingIntent? = null
    private var alarmId: String? = null
    private var timer: Runnable? = null
    private val callback = object : CameraManager.TorchCallback() {
        override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
            if (!observing || cameraId != rearTorch) return
            if (!enabled) {
                startedAt = 0
                cancelDeadline()
                state.value = if (turnedOff) "Turned off automatically" else "Flashlight off"
                turnedOff = false
            } else if (startedAt == 0L) {
                startedAt = SystemClock.elapsedRealtime()
                schedule()
            }
        }

        override fun onTorchModeUnavailable(cameraId: String) {
            if (!observing || cameraId != rearTorch) return
            startedAt = 0
            cancelDeadline()
            state.value = "Flashlight unavailable while the camera is in use"
        }
    }

    fun update(seconds: Int, reschedule: Boolean = false) {
        val changed = timeoutSeconds != seconds
        timeoutSeconds = seconds
        if (observing) {
            if ((changed || reschedule) && startedAt != 0L) schedule()
            return
        }
        if (context.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            state.value = "Camera permission needed to control the flashlight"
            return
        }
        val rear = runCatching {
            camera.cameraIdList.firstOrNull { id ->
                val info = camera.getCameraCharacteristics(id)
                info.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK &&
                    info.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            }
        }.getOrNull()
        if (rear == null) {
            state.value = "No rear flashlight available"
            return
        }
        rearTorch = rear
        observing = true
        try {
            camera.registerTorchCallback(callback, handler)
            state.value = "Checking flashlight…"
        } catch (_: RuntimeException) {
            observing = false
            state.value = "Couldn’t observe the flashlight"
        }
    }

    fun deadline(id: String) {
        val old = if (alarmId == id && observing && startedAt > 0L) rearTorch else null
        if (old == null) return
        cancelDeadline()
        val due = startedAt + timeoutSeconds * 1_000L
        if (SystemClock.elapsedRealtime() < due) {
            schedule()
            return
        }
        try {
            camera.setTorchMode(old, false)
            turnedOff = true
        } catch (_: Exception) {
            state.value = "Couldn’t turn off the flashlight"
        }
    }

    private fun schedule() {
        cancelDeadline()
        val id = UUID.randomUUID().toString()
        alarmId = id
        val due = startedAt + timeoutSeconds * 1_000L
        val pending = PendingIntent.getBroadcast(context, 0,
            Intent(context, FlashlightDeadlineReceiver::class.java).setData(Uri.fromParts("mods-flashlight", id, null)),
            PendingIntent.FLAG_IMMUTABLE)
        alarm = pending
        val now = SystemClock.elapsedRealtime()
        val exact = alarmsAllowExact(alarms)
        try {
            if (exact) alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, maxOf(now, due), pending)
            else alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, maxOf(now, due), pending)
        } catch (_: SecurityException) {
            alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, maxOf(now, due), pending)
        }
        timer = Runnable { deadline(id) }.also { handler.postDelayed(it, (due - now).coerceAtLeast(0)) }
        state.value = "Flashlight on · ${timeoutSeconds}s timeout"
    }

    private fun cancelDeadline() {
        timer?.let(handler::removeCallbacks)
        timer = null
        alarm?.let {
            alarms.cancel(it)
            it.cancel()
        }
        alarm = null
        alarmId = null
    }

    override fun close() {
        cancelDeadline()
        if (observing) camera.unregisterTorchCallback(callback)
        observing = false
        startedAt = 0
        state.value = "Disabled"
    }
}

internal fun alarmsAllowExact(alarms: AlarmManager) = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()

class FlashlightDeadlineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        intent.data?.schemeSpecificPart?.let(context.mods::flashlightDeadline)
    }
}
