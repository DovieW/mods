package com.doview.androidmods.bus

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.doview.androidmods.core.BusArrival
import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.StopCoordinates
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.app.FlorisAppActivity
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal sealed interface BusReminderStatus {
    data object Idle : BusReminderStatus
    data class Tracking(val trip: BusTrip, val metersFromStop: Int? = null) : BusReminderStatus
    data class Ended(val message: String) : BusReminderStatus
}

class BusReminderService : Service() {
    private val manager by lazy { getSystemService(LocationManager::class.java) }
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { end("Trip reminder expired.") }
    private var trip: BusTrip? = null
    private var arrival: BusArrival? = null
    private var deadline = 0L
    private var featureWatch: Job? = null
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            val active = trip ?: return
            if (SystemClock.elapsedRealtime() >= deadline) {
                end("Trip reminder expired.")
                return
            }
            if (!location.hasAccuracy() || !hasPreciseLocation(this@BusReminderService)) return
            val coordinates = runCatching { StopCoordinates(location.latitude, location.longitude) }.getOrNull() ?: return
            val age = (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000
            val reading = arrival?.update(coordinates, location.accuracy, age) ?: return
            if (reading.arrived) {
                val alerted = BusArrivalAlarm.arrive(this@BusReminderService, active)
                end(if (alerted) "Arrived near " + active.stop.name else "Arrived. Turn on the bus arrival alarm for next time.")
            } else mutableStatus.value = BusReminderStatus.Tracking(active, reading.distanceMeters)
        }

        override fun onProviderDisabled(provider: String) {
            if (trip != null && availableProviders().isEmpty()) end("Location was turned off. Start again when it is available.")
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            end("Trip reminder stopped.")
            return START_NOT_STICKY
        }
        val selected = intent?.takeIf { it.action == START }?.let(::readTrip)
        if (selected == null || mods.config.value?.busReminderEnabled != true ||
            !hasPreciseLocation(this) || !BusArrivalAlarm.available(this)
        ) {
            end("The trip needs precise location and arrival notifications.")
            return START_NOT_STICKY
        }
        stopMonitoring()
        BusArrivalAlarm.clear(this)
        trip = selected
        arrival = BusArrival(selected.stop.coordinates, selected.radius)
        deadline = SystemClock.elapsedRealtime() + MAX_TRIP_DURATION
        try {
            val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
            ServiceCompat.startForeground(this, TRACKING_ID, trackingNotification(selected), type)
            val providers = availableProviders()
            if (providers.isEmpty()) {
                end("Turn on location before starting a trip.")
                return START_NOT_STICKY
            }
            mutableStatus.value = BusReminderStatus.Tracking(selected)
            for (provider in providers) listen(provider)
            handler.postDelayed(timeout, MAX_TRIP_DURATION)
            featureWatch = mods.appScope.launch {
                mods.config.collect { if (it?.busReminderEnabled != true) end("Get Off the Bus was turned off.") }
            }
        } catch (_: RuntimeException) {
            end("Android could not start a location reminder.")
        }
        return START_NOT_STICKY
    }

    private fun availableProviders(): List<String> =
        listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter(manager::isProviderEnabled)

    // The service verifies the runtime grant immediately before registering and handles a concurrent revocation.
    @SuppressLint("MissingPermission")
    private fun listen(provider: String) {
        manager.requestLocationUpdates(provider, 5_000L, 0f, listener, Looper.getMainLooper())
    }

    private fun openReminder() = PendingIntent.getActivity(
        this, 0, Intent(this, FlorisAppActivity::class.java).putExtra("screen", ModId.BUS_REMINDER.id),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun trackingNotification(trip: BusTrip): Notification =
        NotificationCompat.Builder(this, trackingChannel())
            .setSmallIcon(R.drawable.mods_ic_bus)
            .setContentTitle("Get Off the Bus")
            .setContentText("Watching for " + trip.stop.name)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(openReminder())
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "Stop trip", PendingIntent.getService(this, 1,
                Intent(this, BusReminderService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE))
            .build()

    private fun trackingChannel(): String {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(TRACKING_CHANNEL, "Active bus reminder", NotificationManager.IMPORTANCE_LOW),
        )
        return TRACKING_CHANNEL
    }

    private fun end(message: String) {
        mutableStatus.value = BusReminderStatus.Ended(message)
        stopMonitoring()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun stopMonitoring() {
        if (trip != null) manager.removeUpdates(listener)
        trip = null
        arrival = null
        handler.removeCallbacks(timeout)
        featureWatch?.cancel()
        featureWatch = null
    }

    override fun onDestroy() {
        if (trip != null) mutableStatus.value = BusReminderStatus.Ended("Trip reminder stopped.")
        stopMonitoring()
        super.onDestroy()
    }

    private fun readTrip(intent: Intent): BusTrip? = runCatching {
        val stop = BusStop(intent.getStringExtra("name").orEmpty(),
            StopCoordinates(intent.getDoubleExtra("latitude", Double.NaN), intent.getDoubleExtra("longitude", Double.NaN)))
        BusTrip(stop, intent.getIntExtra("radius", 0), intent.getStringExtra("reminder").orEmpty())
    }.getOrNull()

    companion object {
        private const val START = "com.doview.androidmods.bus.START"
        private const val STOP = "com.doview.androidmods.bus.STOP"
        private const val TRACKING_CHANNEL = "bus-tracking"
        private const val TRACKING_ID = 3510
        private const val MAX_TRIP_DURATION = 3 * 60 * 60_000L
        private val mutableStatus = MutableStateFlow<BusReminderStatus>(BusReminderStatus.Idle)
        internal val status = mutableStatus.asStateFlow()

        internal fun hasPreciseLocation(context: Context) =
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

        internal fun start(context: Context, trip: BusTrip) {
            ContextCompat.startForegroundService(context, Intent(context, BusReminderService::class.java).setAction(START)
                .putExtra("name", trip.stop.name).putExtra("latitude", trip.stop.coordinates.latitude)
                .putExtra("longitude", trip.stop.coordinates.longitude).putExtra("radius", trip.radius)
                .putExtra("reminder", trip.reminder))
        }

        internal fun stop(context: Context) {
            BusArrivalAlarm.clear(context)
            context.stopService(Intent(context, BusReminderService::class.java))
        }
    }
}
