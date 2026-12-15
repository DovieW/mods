package com.doview.androidmods.remotesend

import android.content.Context
import android.os.SystemClock
import com.doview.androidmods.core.remotesend.*
import com.doview.androidmods.mods
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import okhttp3.RequestBody.Companion.toRequestBody

internal enum class HomeResult { SENT, RETRY, UNKNOWN }

private data class Snapshot(val device: Device, val route: DeviceRoute, val ticket: String, val sample: ActivitySample)

private class Exchange(val device: Device, val route: DeviceRoute) {
    val id = UUID.randomUUID().toString()
    val crypto = TransferCrypto(unb64(device.key), id)
    private val api = RemoteApi(route)
    private val path = "/v1/transfers/$id"

    suspend fun stage(body: JsonObject, bytes: ByteArray? = null, session: String? = null) {
        val encrypted = b64(crypto.encrypt(0, body.toString().encodeToByteArray()))
        val request = CreateTransfer(id, if (bytes == null) "copy" else "paste",
            bytes?.size?.toLong() ?: 0L, encrypted, session)
        val first = api.json<TransferStatus>("/v1/transfers", "POST", remoteJson.encodeToString(request))
        require(first.id == id && first.pair_id == route.pairId && first.state == "uploading" && first.parts.isEmpty())
        if (bytes != null) api.request("$path/chunks/1", "PUT", crypto.encrypt(1, bytes).toRequestBody(RemoteApi.BINARY))
    }

    suspend fun complete(): TransferStatus {
        var result = api.json<TransferStatus>("$path/complete", "POST")
        var interval = 45L
        while (true) {
            require(result.id == id && result.pair_id == route.pairId)
            if (result.state != "queued" && result.state != "received") return result
            delay(interval)
            interval = (interval * 2).coerceAtMost(400)
            result = api.json(path)
        }
    }

    suspend fun snapshot(finish: Long, previous: String?, phoneRdp: Boolean): Snapshot {
        val start = SystemClock.elapsedRealtime() - finish
        stage(buildJsonObject {
            put("id", id)
            put("action", "focus")
            if (phoneRdp) put("phone_rdp", true)
            previous?.let { put("previous", it) }
        })
        val status = complete()
        require(status.state == "copied")
        val (age, mode) = crypto.focus(requireNotNull(status.signature))
        return Snapshot(device, route, id, ActivitySample(device.pairId, age, mode,
            device.workTarget, start, SystemClock.elapsedRealtime() - finish))
    }
}

private suspend fun probe(device: Device, at: Long, previous: String?, phoneRdp: Boolean): Snapshot {
    require(device.canSend(RemoteAction.PASTE))
    var denied: RemoteDenied? = null
    for (route in device.ordered()) {
        try {
            val result = withTimeoutOrNull(if (route.relay) 5500L else 2000L) {
                Exchange(device, route).snapshot(at, previous, phoneRdp)
            }
            if (result != null) return result
        } catch (_: RouteOffline) {
            continue
        } catch (error: RemoteDenied) {
            if (error.status != 409 || route.relay) throw error
            denied = error
        }
    }
    throw (denied ?: RouteOffline())
}

// No outbox entry, resume, route fallback or retry after the dispatch boundary.
internal class HomeDelivery(private val context: Context, private val phoneRdp: Boolean = false, private val expectedPair: String? = null) {
    private val store = RemoteStore(context)
    private var samples = emptyList<Snapshot>()
    private val attempt = HomeAttempt()
    var offline = false
        private set

    fun stillBound() = phoneRdp && store.followsRdp()

    fun boundPc(): Pair<String, String>? = runCatching {
        val pc = devices().single()
        require(pc.canSend(RemoteAction.PASTE))
        pc.pairId to pc.name
    }.getOrNull()

    private fun devices(): List<Device> {
        check(context.mods.config.value?.remoteSendEnabled == true)
        return store.devices().filter { if (phoneRdp) it.phoneRdp else it.followHome }
            .also { if (phoneRdp) require(it.size == 1 && (expectedPair == null || it.single().pairId == expectedPair)) }
    }

    private fun resolve(snapshots: List<Snapshot>, search: Boolean): HomeRoute {
        val samples = snapshots.map { it.sample }
        return if (phoneRdp) phoneRdpRoute(samples) else homeRoute(samples, search)
    }

    fun label(route: HomeRoute.Desktop) = samples.single { it.device.pairId == route.device }.device.name

    suspend fun detect(allowSearch: Boolean): HomeRoute {
        val at = SystemClock.elapsedRealtime()
        return try {
            samples = withContext(Dispatchers.IO) {
                devices().map { async { probe(it, at, null, phoneRdp) } }.awaitAll()
            }
            resolve(samples, allowSearch)
        } catch (failure: Exception) {
            currentCoroutineContext().ensureActive()
            offline = failure is RouteOffline
            HomeRoute.Hold
        }
    }

    suspend fun deliver(target: HomeRoute.Desktop, text: String, enter: () -> Boolean, active: () -> Boolean): HomeResult {
        try {
            return withTimeout(14000) {
                val approved = samples.map { it.device }
                val now = SystemClock.elapsedRealtime()
                val checked = withContext(Dispatchers.IO) {
                    require(devices() == approved)
                    samples.map { first -> async {
                        val bound = first.device.pairId == target.device || first.device.pairId == target.via
                        probe(first.device, now, first.ticket.takeIf { bound }, phoneRdp)
                    } }.awaitAll()
                }
                require(resolve(checked, false) == target)
                val selected = checked.single { it.device.pairId == target.device }
                val exchange = Exchange(selected.device, selected.route)
                val caps = RemoteApi(selected.route).json<Capabilities>("/v1/capabilities")
                require(caps.online && caps.paste_controls)
                val session = requireNotNull(caps.session)
                val send = target.enter && enter()
                val bytes = text.encodeToByteArray()
                require(bytes.size in 1..1_048_576 && text.isNotBlank())
                val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
                val manifest = Manifest(exchange.id, "dictate", null, listOf(
                    Item("text", "Dictation.txt", "text/plain", bytes.size.toLong(), digest)), send, false, session)
                exchange.stage(buildJsonObject {
                    remoteJson.encodeToJsonElement(manifest).jsonObject.forEach { (key, value) -> put(key, value) }
                    put("focus", selected.ticket)
                }, bytes, session)
                require(withContext(Dispatchers.IO) { devices() == approved })
                ensureActive()
                check(active() && (!send || enter()) && SystemClock.elapsedRealtime() - now < 5500)
                attempt.commit()
                val result = exchange.complete()
                require(exchange.crypto.validReceipt(result.state, requireNotNull(result.signature)))
                when (result.state) {
                    "paste_requested" -> HomeResult.SENT
                    "failed" -> HomeResult.RETRY
                    else -> HomeResult.UNKNOWN
                }
            }
        } catch (failure: Exception) {
            currentCoroutineContext().ensureActive()
            offline = failure is RouteOffline && !attempt.committed
            return if (attempt.canRetry(false)) HomeResult.RETRY else HomeResult.UNKNOWN
        }
    }
}
