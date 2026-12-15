package com.doview.androidmods.core

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

data class StopCoordinates(val latitude: Double, val longitude: Double) {
    init {
        require(latitude in -90.0..90.0 && longitude in -180.0..180.0)
    }

    fun distanceTo(other: StopCoordinates): Double {
        val latDelta = Math.toRadians(other.latitude - latitude)
        val lonDelta = Math.toRadians(other.longitude - longitude)
        val halfChord = (sin(latDelta / 2).let { it * it } +
            cos(Math.toRadians(latitude)) * cos(Math.toRadians(other.latitude)) *
            sin(lonDelta / 2).let { it * it }).coerceIn(0.0, 1.0)
        return 6_371_000 * 2 * atan2(sqrt(halfChord), sqrt(1 - halfChord))
    }

    companion object {
        private val coordinates = Regex("""\s*([+-]?\d{1,3}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)\s*""")

        fun parse(value: String): StopCoordinates? {
            val match = coordinates.matchEntire(value) ?: return null
            val latitude = match.groupValues[1].toDouble()
            val longitude = match.groupValues[2].toDouble()
            return if (latitude in -90.0..90.0 && longitude in -180.0..180.0) {
                StopCoordinates(latitude, longitude)
            } else null
        }
    }
}

/** One reminder may fire once, using a recent fix accurate enough for the selected radius. */
class BusArrival(private val stop: StopCoordinates, private val radiusMeters: Int) {
    init {
        require(radiusMeters in 100..2_000)
    }

    private var delivered = false

    fun update(fix: StopCoordinates, accuracyMeters: Float, ageMillis: Long): Reading? {
        if (delivered || ageMillis !in 0..30_000 || accuracyMeters !in 0f..(radiusMeters / 2f)) return null
        val distance = fix.distanceTo(stop)
        delivered = distance + accuracyMeters <= radiusMeters
        return Reading(distance.toInt(), arrived = delivered)
    }

    data class Reading(val distanceMeters: Int, val arrived: Boolean)
}
