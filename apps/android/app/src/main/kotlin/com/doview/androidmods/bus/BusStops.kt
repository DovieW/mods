package com.doview.androidmods.bus

import android.content.Context
import android.location.Address
import android.location.Geocoder
import android.net.Uri
import android.os.Build
import com.doview.androidmods.core.StopCoordinates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

internal data class BusStop(val name: String, val coordinates: StopCoordinates)

internal data class BusTrip(val stop: BusStop, val radius: Int, val reminder: String) {
    init {
        require(stop.name.length in 1..150 && radius in 100..2_000 && reminder.length <= 240)
    }
}

internal class SavedBusStops(context: Context) {
    private val prefs = context.getSharedPreferences("bus-saved-stops", Context.MODE_PRIVATE)

    fun load(): List<BusStop> = runCatching {
        val list = JSONArray(prefs.getString("stops", "[]"))
        List(list.length()) { index ->
            val row = list.getJSONObject(index)
            BusStop(row.getString("label"), StopCoordinates(row.getDouble("lat"), row.getDouble("lon")))
        }
    }.getOrDefault(emptyList())

    fun save(stops: List<BusStop>) {
        val rows = JSONArray()
        for (stop in stops.distinctBy(BusStop::coordinates).take(25)) {
            rows.put(JSONObject().put("label", stop.name)
                .put("lat", stop.coordinates.latitude).put("lon", stop.coordinates.longitude))
        }
        prefs.edit().putString("stops", rows.toString()).apply()
    }
}

internal fun coordinatesFromStopInput(input: String): StopCoordinates? {
    StopCoordinates.parse(input)?.let { return it }
    val uri = Uri.parse(input.trim())
    if (uri.scheme == "geo") {
        val value = uri.schemeSpecificPart.substringBefore('?')
        return StopCoordinates.parse(value)
    }
    val mapHosts = setOf("www.google.com", "google.com", "maps.google.com", "www.google.co.uk", "maps.apple.com", "www.openstreetmap.org")
    if (uri.scheme != "https" || uri.host !in mapHosts) return null
    return sequenceOf(uri.getQueryParameter("query"), uri.getQueryParameter("q"), uri.getQueryParameter("ll"),
        uri.path?.substringAfter("/@", "")?.split(',')?.take(2)?.joinToString(","))
        .filterNotNull().firstNotNullOfOrNull(StopCoordinates::parse)
}

internal suspend fun findBusStops(context: Context, query: String): List<BusStop> {
    if (!Geocoder.isPresent()) return emptyList()
    val geocoder = Geocoder(context)
    val addresses = withTimeoutOrNull(8_000) {
        if (Build.VERSION.SDK_INT >= 33) {
            suspendCancellableCoroutine<List<Address>> { result ->
                geocoder.getFromLocationName(query, 6, object : Geocoder.GeocodeListener {
                    override fun onGeocode(addresses: MutableList<Address>) { result.resume(addresses) }
                    override fun onError(errorMessage: String?) { result.resume(emptyList()) }
                })
            }
        } else withContext(Dispatchers.IO) {
            @Suppress("DEPRECATION")
            geocoder.getFromLocationName(query, 6).orEmpty()
        }
    }.orEmpty()
    return addresses.filter { it.hasLatitude() && it.hasLongitude() }.map {
        val name = it.getAddressLine(0) ?: it.featureName ?: query
        BusStop(name.take(150), StopCoordinates(it.latitude, it.longitude))
    }.distinctBy(BusStop::coordinates)
}
