package com.doview.androidmods.remotesend

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PersistableBundle
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import com.doview.androidmods.core.remotesend.*
import com.doview.androidmods.mods
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

internal sealed interface Source {
    data class Text(val value: String) : Source
    data class FileUri(val uri: Uri) : Source
}

internal class RemoteApi(private val base: HttpUrl, private val bearer: String) {
    constructor(device: Device) : this(endpoint(device.url), device.token)
    constructor(route: DeviceRoute) : this(endpoint(route.url), route.token)

    suspend inline fun <reified T> json(path: String, method: String = "GET", data: String = "{}"): T =
        remoteJson.decodeFromString(request(path, method, if (method == "POST") data.toRequestBody(JSON) else null))

    suspend fun request(path: String, method: String, body: RequestBody? = null): String =
        suspendCancellableCoroutine { continuation ->
            val request = Request.Builder().url(base.resolve(path)!!).header("Authorization", "Bearer $bearer")
                .method(method, body).build()
            val call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWith(Result.failure(RouteOffline()))
                }

                override fun onResponse(call: Call, response: Response) {
                    val result = runCatching {
                        response.use {
                            if (it.code in setOf(502, 503, 504, 521, 522, 523, 524)) throw RouteOffline()
                            if (!it.isSuccessful) throw RemoteDenied(it.code, when (it.code) {
                                401 -> "Pairing expired or was revoked"
                                404 -> "Transfer unavailable"
                                409 -> "The destination can’t accept this transfer"
                                507 -> "The relay is out of storage"
                                else -> "Transfer service returned HTTP ${it.code}"
                            })
                            val source = checkNotNull(it.body).source()
                            if (source.request(131_073)) throw IOException("Response too large")
                            source.readUtf8()
                        }
                    }
                    if (continuation.isActive) continuation.resumeWith(result)
                }
            })
        }

    companion object {
        val JSON = "application/json".toMediaType()
        val BINARY = "application/octet-stream".toMediaType()
        private val client = OkHttpClient.Builder().retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS).callTimeout(60, TimeUnit.SECONDS).build()

        fun endpoint(url: String): HttpUrl = url.toHttpUrl().also {
            require(it.isHttps && it.encodedUsername.isEmpty() && it.encodedPassword.isEmpty() &&
                it.query == null && it.fragment == null && it.encodedPath == "/") { "Use the HTTPS server address" }
        }
    }
}

internal object RemoteTransfers {
    data class Progress(val id: String, val status: String, val fraction: Float? = null)
    private val state = MutableStateFlow<Progress?>(null)
    val active = state.asStateFlow()
    private var job: Job? = null

    private data class Input(val name: String, val mime: String, val kind: String, val open: () -> InputStream)

    suspend fun stage(
        context: Context,
        device: Device,
        action: RemoteAction,
        folder: String?,
        sources: List<Source>,
        enterAfterPaste: Boolean = false,
        selectAllBeforePaste: Boolean = false,
        directOnly: Boolean = false,
        progress: (String) -> Unit,
    ): Outgoing = withContext(Dispatchers.IO) {
        require(device.canSend(action)) { "This device has not approved that action." }
        require(!directOnly || device.hasDirect && device.routePreference != RoutePreference.RELAY)
        val session = if (action == RemoteAction.PASTE) {
            device.capabilities().session ?: throw IOException("Unlock the desktop to paste")
        } else null
        require(sources.isNotEmpty() && sources.size <= 32) { "Choose up to 32 items" }
        val id = UUID.randomUUID().toString()
        val store = RemoteStore(context)
        require(action != RemoteAction.SAVE || !folder.isNullOrBlank()) { "Choose a folder configured on the desktop" }
        val target = store.directory(id)
        check(target.mkdirs())
        val crypto = TransferCrypto(unb64(device.key), id)
        val chunk = ByteArray(CHUNK_BYTES)
        var index = 1
        var used = 0
        var total = 0L
        fun flush() {
            File(target, index.toString()).writeBytes(crypto.encrypt(index, chunk, used))
            index++
            used = 0
        }
        try {
            val items = sources.mapIndexed { sourceIndex, source ->
                val input = source.input(context, sourceIndex + 1)
                require(input.kind != "file" || "file" in device.approved) { "This device does not accept files." }
                val digest = MessageDigest.getInstance("SHA-256")
                var length = 0L
                input.open().use { stream ->
                    while (true) {
                        ensureActive()
                        val n = stream.read(chunk, used, chunk.size - used)
                        if (n < 0) break
                        total += n
                        length += n
                        require(total <= MAX_SEND_BYTES) { "A send can contain up to 1 GiB" }
                        digest.update(chunk, used, n)
                        used += n
                        if (used == chunk.size) {
                            flush()
                            progress("Preparing ${total / (1024 * 1024)} MiB…")
                        }
                    }
                }
                Item(input.kind, input.name, input.mime, length, digest.digest().joinToString("") { "%02x".format(it) })
            }
            if (used > 0) flush()
            val manifest = Manifest(id, action.id, folder.takeIf { action == RemoteAction.SAVE }, items,
                enter_after_paste = enterAfterPaste, select_all_before_paste = selectAllBeforePaste, paste_session = session)
            val data = remoteJson.encodeToString(manifest).encodeToByteArray()
            check(data.size <= 64 * 1024 - 16) { "Item descriptions are too large" }
            val outgoing = Outgoing(device.pairId, CreateTransfer(id, action.id, total, b64(crypto.encrypt(0, data)), session), index - 1, directOnly = directOnly, allowAlternate = true)
            store.save(outgoing)
            outgoing
        } catch (failure: Exception) {
            target.deleteRecursively()
            throw failure
        }
    }

    private fun Source.input(context: Context, position: Int): Input = when (this) {
        is Source.Text -> Input("Dictation.txt", "text/plain", "text") {
            ByteArrayInputStream(value.encodeToByteArray())
        }
        is Source.FileUri -> {
            require(uri.scheme == "content") { "Choose a file from an Android document provider" }
            val resolver = context.contentResolver
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }?.take(240) ?: "Item $position"
            val mime = resolver.getType(uri)?.take(150) ?: "application/octet-stream"
            Input(name, mime, if (mime.startsWith("image/")) "image" else "file") {
                resolver.openInputStream(uri) ?: throw IOException("Android can’t open $name")
            }
        }
    }

    suspend fun newAttempt(context: Context, previous: Outgoing): Outgoing = withContext(Dispatchers.IO) {
        check(previous.state in setOf("expired", "failed", "outcome_unknown"))
        val store = RemoteStore(context)
        val device = store.devices().find { it.pairId == previous.pairId } ?: throw IOException("Destination removed")
        require(store.read(previous.request.id) == previous)
        val id = UUID.randomUUID().toString()
        val key = unb64(device.key)
        val session = if (previous.request.action == "paste") {
            device.capabilities().session ?: throw IOException("Unlock the desktop first")
        } else null
        val old = TransferCrypto(key, previous.request.id)
        val fresh = TransferCrypto(key, id)
        val manifest = previous.openManifest(device)
        require(device.permits(manifest)) { "Check this device’s approved actions" }
        val target = store.directory(id)
        check(target.mkdirs())
        try {
            for (part in 1..previous.parts) {
                ensureActive()
                val bytes = old.decrypt(part, File(store.directory(previous.request.id), part.toString()).readBytes())
                File(target, part.toString()).writeBytes(fresh.encrypt(part, bytes))
            }
            val encrypted = b64(fresh.encrypt(0, remoteJson.encodeToString(manifest.copy(id = id, paste_session = session)).encodeToByteArray()))
            Outgoing(previous.pairId, previous.request.copy(id = id, manifest = encrypted, paste_session = session),
                previous.parts, directOnly = previous.directOnly, allowAlternate = previous.allowAlternate).also {
                store.save(it)
                (1..previous.parts).forEach { part -> File(store.directory(previous.request.id), part.toString()).delete() }
            }
        } catch (failure: Exception) {
            target.deleteRecursively()
            throw failure
        }
    }

    fun start(context: Context, id: String): Boolean {
        if (active.value?.fraction != null) return false
        state.value = Progress(id, "Preparing delivery…", 0f)
        val scheduled = if (Build.VERSION.SDK_INT >= 34) {
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build()
            val info = JobInfo.Builder(JOB, ComponentName(context, RemoteSendJob::class.java))
                .setUserInitiated(true).setRequiredNetwork(req)
                .setExtras(PersistableBundle().apply { putString("id", id) }).build()
            runCatching { context.getSystemService(JobScheduler::class.java).schedule(info) == JobScheduler.RESULT_SUCCESS }
                .getOrDefault(false)
        } else false
        val accepted = scheduled || runCatching {
            ContextCompat.startForegroundService(context, Intent(context, RemoteSendService::class.java).putExtra("id", id))
            true
        }.getOrDefault(false)
        if (!accepted) state.value = Progress(id, "Open Remote Send to retry")
        return accepted
    }

    fun run(context: Context, id: String, complete: () -> Unit): Job =
        context.mods.appScope.launch {
            try {
                upload(context, id)
            } catch (failure: CancellationException) {
                state.value = Progress(id, "Paused · check delivery in history")
                throw failure
            } catch (failure: Exception) {
                state.value = Progress(id, (failure as? IOException)?.message ?: "Delivery interrupted · retry to resume")
            } finally {
                complete()
            }
        }.also { job = it }

    fun stop() { job?.cancel() }
    suspend fun stopAndJoin() { job?.cancelAndJoin() }

private val deliveryLock = kotlinx.coroutines.sync.Mutex()

    suspend fun cancel(context: Context, record: Outgoing): String {
        if (active.value?.id == record.request.id) job?.cancelAndJoin()
        return inspect(context, record, "DELETE").also { state.value = Progress(record.request.id, it) }
    }

    private suspend fun upload(context: Context, id: String) = withContext(Dispatchers.IO) {
        deliveryLock.withLock {
            val store = RemoteStore(context)
            var saved = store.read(id)
            val current = withTimeoutOrNull(5_000) { context.mods.config.filterNotNull().first() }
            if (current?.remoteSendEnabled != true) throw IOException("Enable Remote Send to resume")
            val device = store.devices().find { it.pairId == saved.pairId } ?: throw IOException("Pair the desktop again")
            val path = "/v1/transfers/$id"
            if (saved.commitStarted || saved.state !in setOf("ready", "uploading")) {
                val route = device.statusRoute(saved)
                val status = RemoteApi(route).json<TransferStatus>(path)
                state.value = Progress(id, acceptStatus(store, device, saved, route, status))
                return@withLock
            }
            if (saved.route == null && saved.state == "uploading") {
                // Old versions lacked a commit marker. Reconcile one authoritative route before resuming.
                val route = device.statusRoute(saved)
                val status = RemoteApi(route).json<TransferStatus>(path)
                require(status.id == id && status.pair_id == route.pairId)
                if (status.state != "uploading") {
                    state.value = Progress(id, acceptStatus(store, device, saved, route, status))
                    return@withLock
                }
            }
            val manifest = saved.openManifest(device)
            fun checkPermission(route: DeviceRoute) {
                ensureActive()
                val latest = store.devices().find { it.pairId == device.pairId && it.key == device.key }
                if (context.mods.config.value?.remoteSendEnabled != true || latest == null ||
                    !latest.permits(manifest) || route !in latest.uploadRoutes(saved)) {
                    throw IOException("Check Remote Send and this device’s permissions")
                }
            }
            fun expired(): Boolean {
                if (!saved.expired()) return false
                store.save(saved.copy(state = "expired"))
                state.value = Progress(id, "Expired · choose Send again to start a new transfer")
                return true
            }
            if (expired()) return@withLock
            for (route in device.uploadRoutes(saved)) {
                checkPermission(route)
                val api = RemoteApi(route)
                try {
                    val caps = api.json<Capabilities>("/v1/capabilities")
                    if (!route.relay && !caps.online) continue
                    if (saved.request.action == "paste") {
                        val session = caps.session ?: continue
                        if (!caps.online) continue
                        if (saved.request.paste_session == null) {
                            // An unsubmitted v1 record. Do not re-encrypt the v1 manifest under the same nonce.
                            require(saved.state == "ready" && manifest.paste_session == null)
                            saved = saved.copy(request = saved.request.copy(paste_session = session))
                            store.save(saved)
                        }
                        if (session != saved.request.paste_session) continue
                    }
                    saved = saved.copy(route = route.kind, state = "uploading")
                    store.save(saved)
                    val first = api.json<TransferStatus>("/v1/transfers", "POST", remoteJson.encodeToString(saved.request))
                    require(first.id == id && first.pair_id == route.pairId)
                    if (first.state != "uploading") {
                        state.value = Progress(id, acceptStatus(store, device, saved, route, first))
                        return@withLock
                    }
                    val have = first.parts.toSet()
                    require(have.all { it in 1..saved.parts })
                    for (part in 1..saved.parts) {
                        checkPermission(route)
                        if (part !in have) api.request("$path/chunks/$part", "PUT",
                            File(store.directory(id), part.toString()).asRequestBody(RemoteApi.BINARY))
                        val progress = part.toFloat() / saved.parts
                        val text = "Uploading $part of ${saved.parts} · ${route.kind}"
                        state.value = Progress(id, text, progress)
                        context.getSystemService(NotificationManager::class.java)
                            .notify(NOTIFICATION, notification(context, text, progress))
                    }
                    if (expired()) return@withLock
                    checkPermission(route)
                } catch (_: RouteOffline) {
                    continue
                } catch (failure: RemoteDenied) {
                    if (!route.relay && failure.status == 409) continue
                    throw failure
                }
                // No code path below may change routes or issue another commit for this ID.
                saved = saved.copy(state = "unconfirmed", commitStarted = true)
                store.save(saved)
                var status = api.json<TransferStatus>("$path/complete", "POST")
                for (attempt in 0..15) {
                    val message = acceptStatus(store, device, store.read(id), route, status)
                    if (attempt == 15 || status.state !in setOf("queued", "received")) {
                        state.value = Progress(id, message)
                        return@withLock
                    }
                    state.value = Progress(id, "Waiting for desktop…", 1f)
                    delay(1_000)
                    status = api.json(path)
                }
                return@withLock
            }
            throw IOException(if (saved.request.action == "paste") "No route to the original unlocked session"
                else "Destination unavailable · resume from history")
        }
    }

    suspend fun refresh(context: Context, record: Outgoing): String = inspect(context, record, "GET")

    private suspend fun inspect(context: Context, record: Outgoing, method: String) = withContext(Dispatchers.IO) {
        deliveryLock.withLock {
            val store = RemoteStore(context)
            val saved = store.read(record.request.id)
            val device = store.devices().find { it.pairId == saved.pairId } ?: throw IOException("Destination removed")
            if (saved.state == "ready") return@withLock "Ready to send"
            val route = device.statusRoute(saved)
            val status = RemoteApi(route).json<TransferStatus>("/v1/transfers/${saved.request.id}", method)
            acceptStatus(store, device, saved, route, status)
        }
    }

    private fun acceptStatus(store: RemoteStore, device: Device, saved: Outgoing, route: DeviceRoute, status: TransferStatus): String {
        val receipt = saved.withReceipt(device, route, status)
        store.save(receipt)
        if (receipt.state in setOf("copied", "saved", "paste_requested", "canceled")) {
            (1..saved.parts).forEach { File(store.directory(saved.request.id), it.toString()).delete() }
        }
        return label(receipt.state)
    }

    fun label(state: String): String = when (state) {
        "ready" -> "Ready"
        "uploading" -> "Upload can resume"
        "unconfirmed" -> "Outcome unconfirmed · check delivery"
        "queued" -> "Queued for desktop"
        "received" -> "Received by desktop"
        "copied" -> "Copied on desktop"
        "saved" -> "Saved on desktop"
        "paste_requested" -> "Paste requested"
        "outcome_unknown" -> "Outcome unknown"
        "canceled" -> "Canceled"
        "expired" -> "Expired"
        else -> "Desktop reported a failure"
    }

    const val JOB = 4072
    const val NOTIFICATION = 4073
    fun notification(context: Context, subtitle: String = "Transferring to your computer", progress: Float? = null): Notification {
        val channel = "remote_send_transfer"
        context.getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(channel, "Remote Send transfer", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(context, 0, Intent(context, RemoteSendActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Builder(context, channel).setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("Remote Send").setContentText(subtitle)
            .setOnlyAlertOnce(true).setProgress(100, ((progress ?: 0f) * 100).toInt(), progress == null)
            .setOngoing(true).setContentIntent(open).build()
    }
}

class RemoteSendJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val id = params.extras.getString("id") ?: return false
        if (Build.VERSION.SDK_INT >= 34) setNotification(params, RemoteTransfers.NOTIFICATION,
            RemoteTransfers.notification(this), JOB_END_NOTIFICATION_POLICY_REMOVE)
        RemoteTransfers.run(this, id) { jobFinished(params, false) }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        RemoteTransfers.stop()
        return false
    }
}

class RemoteSendService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTimeout(startId: Int, fgsType: Int) {
        RemoteTransfers.stop()
        stopSelf(startId)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getStringExtra("id")
        if (id == null) stopSelf(startId)
        else {
            startForeground(RemoteTransfers.NOTIFICATION, RemoteTransfers.notification(this))
            RemoteTransfers.run(this, id) { stopSelf(startId) }
        }
        return START_NOT_STICKY
    }
}
