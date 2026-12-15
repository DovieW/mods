package com.doview.androidmods.remotesend

import com.doview.androidmods.core.remotesend.Capabilities
import com.doview.androidmods.core.remotesend.PreferenceEnvelope
import com.doview.androidmods.core.remotesend.PortableSnapshot
import com.doview.androidmods.core.remotesend.open
import com.doview.androidmods.core.remotesend.routeOrder
import java.io.IOException
import kotlinx.serialization.Serializable

@Serializable
internal data class DeviceRoute(val pairId: String, val url: String, val token: String, val relay: Boolean) {
    val kind: String get() = if (relay) "relay" else "direct"
}

internal val Device.routes: List<DeviceRoute>
    get() = listOfNotNull(DeviceRoute(pairId, url, token, relay), additionalRoute)
internal val Device.hasRelay get() = routes.any { it.relay }
internal val Device.hasDirect get() = routes.any { !it.relay }

internal fun Device.ordered(pinned: String? = null): List<DeviceRoute> =
    routeOrder(routePreference, routes.map { it.relay }.toSet(), pinned, relay).map { choice ->
        routes.single { it.relay == choice }
    }

internal fun Device.canSend(action: RemoteAction): Boolean = when (action) {
    RemoteAction.PASTE -> "paste" in approved
    RemoteAction.COPY -> "clipboard" in approved
    RemoteAction.SAVE -> "file" in approved
}

internal val Device.canSendDiagnostics get() = canSend(RemoteAction.SAVE) && ordered().any { !it.relay }

internal class RouteOffline : IOException("Can’t reach the destination")
internal class RemoteDenied(val status: Int, message: String) : IOException(message)

internal suspend fun Device.capabilities(): Capabilities {
    for (route in ordered()) {
        try {
            val reply = RemoteApi(route).json<Capabilities>("/v1/capabilities")
            if (route.relay || reply.online) return reply
        } catch (_: RouteOffline) {
            // A transport outage permits fallback. Authorization and protocol failures do not.
        }
    }
    throw RouteOffline()
}

internal suspend fun confirmPairing(proposed: Device, existing: Device?): Device {
    if (existing != null && existing.routes == proposed.routes) return existing
    if (existing != null) {
        require(existing.key == proposed.key && proposed.routes.containsAll(existing.routes) &&
            existing.offered == proposed.offered && existing.approved == proposed.approved)
    }
    var name = existing?.name
    for (route in proposed.routes) {
        if (existing != null && route in existing.routes) continue
        val api = RemoteApi(route)
        api.json<kotlinx.serialization.json.JsonObject>("/v1/claim", "POST")
        val caps = api.json<Capabilities>("/v1/capabilities")
        require(caps.can_queue == route.relay) { "Choose the transport shown by Desktop Mods." }
        if (name == null) name = caps.name.take(100)
    }
    return proposed.copy(name = name ?: "Desktop Mods")
}

internal data class PreferenceReview(val snapshot: PortableSnapshot, val expires: Long)

internal suspend fun Device.preferences(): PreferenceReview {
    require("preferences" in approved) { "Approve preferences for this device first." }
    for (route in ordered()) {
        try {
            val envelope = RemoteApi(route).json<PreferenceEnvelope>("/v1/preferences")
            return PreferenceReview(envelope.open(key, pairId, System.currentTimeMillis() / 1000), envelope.expires_at)
        } catch (_: RouteOffline) {
            continue
        } catch (error: RemoteDenied) {
            if (error.status != 404) throw error
        }
    }
    throw IOException("No unexpired preference snapshot is available.")
}

internal suspend fun Device.disconnect(): Boolean {
    var complete = true
    for (route in routes) {
        try {
            RemoteApi(route).request("/v1/claim", "DELETE")
        } catch (failure: IOException) {
            if ((failure as? RemoteDenied)?.status != 401) complete = false
        }
    }
    return complete
}
