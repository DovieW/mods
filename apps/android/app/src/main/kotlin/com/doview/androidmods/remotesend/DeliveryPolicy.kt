package com.doview.androidmods.remotesend

import com.doview.androidmods.core.remotesend.Manifest
import com.doview.androidmods.core.remotesend.TransferCrypto
import com.doview.androidmods.core.remotesend.TransferStatus
import com.doview.androidmods.core.remotesend.remoteJson
import com.doview.androidmods.core.remotesend.unb64
import java.io.IOException

internal fun Device.uploadRoutes(record: Outgoing): List<DeviceRoute> {
    if (record.commitStarted || record.state !in setOf("ready", "uploading")) return emptyList()
    // Old records may include private diagnostics. Never expand their route beyond the original pairing.
    return ordered().filter { (record.allowAlternate || it.relay == relay) && (!record.directOnly || !it.relay) }
}

internal fun Device.statusRoute(record: Outgoing): DeviceRoute {
    val route = ordered(record.route ?: "original").single()
    require(!record.directOnly || !route.relay)
    if (route !in ordered()) throw IOException("Restore the original connection preference to check this delivery")
    return route
}

internal fun Device.permits(manifest: Manifest): Boolean =
    RemoteAction.entries.any { it.id == manifest.action && canSend(it) } &&
        ("file" in approved || manifest.items.none { it.kind == "file" })

internal fun Outgoing.expired(now: Long = System.currentTimeMillis()): Boolean =
    now - created >= if (request.action == "paste") 60_000L else 86_400_000L

internal fun Outgoing.openManifest(device: Device): Manifest {
    val key = TransferCrypto(unb64(device.key), request.id)
    val manifest = remoteJson.decodeFromString<Manifest>(key.decrypt(0, unb64(request.manifest)).decodeToString())
    require(device.pairId == pairId && manifest.id == request.id && manifest.action == request.action)
    require(manifest.paste_session == null || manifest.paste_session == request.paste_session)
    return manifest
}

internal fun Outgoing.withReceipt(device: Device, via: DeviceRoute, status: TransferStatus): Outgoing {
    require(device.pairId == pairId && via == device.statusRoute(this))
    require(status.id == request.id && status.pair_id == via.pairId)
    if (status.state !in setOf("uploading", "queued", "expired", "canceled")) {
        val valid = TransferCrypto(unb64(device.key), status.id).validReceipt(status.state, status.signature.orEmpty())
        if (!valid) throw IOException("Desktop receipt could not be verified")
    }
    val result = if (commitStarted && status.state == "uploading") "unconfirmed" else status.state
    return copy(state = result, route = via.kind, commitStarted = commitStarted || result != "uploading")
}
