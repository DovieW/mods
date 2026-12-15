package com.doview.androidmods.ui

import android.content.ClipData
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.remotesend.Capabilities
import com.doview.androidmods.history.DictationRunEntry
import com.doview.androidmods.history.createRunDiagnostics
import com.doview.androidmods.mods
import com.doview.androidmods.remotesend.Device
import com.doview.androidmods.remotesend.canSendDiagnostics
import com.doview.androidmods.remotesend.ordered
import com.doview.androidmods.remotesend.RemoteAction
import com.doview.androidmods.remotesend.RemoteApi
import com.doview.androidmods.remotesend.RemoteSendActivity
import com.doview.androidmods.remotesend.RemoteStore
import com.doview.androidmods.remotesend.RemoteTransfers
import com.doview.androidmods.remotesend.Source
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RunDiagnosticsActions(run: DictationRunEntry, hasScreenshot: Boolean) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val store = remember(context) { RemoteStore(context) }
    val config by context.mods.config.collectAsStateWithLifecycle()
    val active by RemoteTransfers.active.collectAsStateWithLifecycle()
    var target by remember { mutableStateOf<Pair<Device, String>?>(null) }
    var includeScreenshot by remember(run.id) { mutableStateOf(true) }
    var picking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var transferId by remember(run.id) { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    val transfer = active?.takeIf { it.id == transferId }

    LaunchedEffect(config?.remoteSendEnabled) {
        if (config?.remoteSendEnabled == true) {
            target = withContext(Dispatchers.IO) { runCatching { store.diagnosticsTarget() }.getOrNull() }
        }
    }

    fun prepare(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                block()
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                message = (failure as? IOException)?.message ?: "Couldn’t prepare the diagnostics bundle"
            } finally {
                busy = false
            }
        }
    }

    fun send(destination: Pair<Device, String>, rememberTarget: Boolean) = prepare {
        val (device, folder) = destination
        val uri = createRunDiagnostics(context, run, hasScreenshot && includeScreenshot)
        val staged = try {
            RemoteTransfers.stage(context, device, RemoteAction.SAVE, folder, listOf(Source.FileUri(uri)), directOnly = true) {}
        } finally {
            withContext(NonCancellable + Dispatchers.IO) {
                runCatching { context.contentResolver.delete(uri, null, null) }
            }
        }
        transferId = staged.request.id
        val started = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && RemoteTransfers.start(context, staged.request.id)
        if (!started) message = "Logs are ready to resume in Remote Send."
        if (rememberTarget) {
            withContext(Dispatchers.IO) { store.setDiagnosticsTarget(device, folder) }
            target = destination
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Diagnostics include this run’s delivery events${if (hasScreenshot && includeScreenshot) " and saved screenshot" else ""}.")
        if (hasScreenshot) Toggle("Include screenshot", includeScreenshot) { includeScreenshot = it }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (config?.remoteSendEnabled == true) {
                Button(enabled = !busy && active?.fraction == null && transferId == null, onClick = {
                    val destination = target
                    if (destination == null) picking = true else send(destination, rememberTarget = false)
                }) { Text(target?.let { "Send logs to ${it.first.name}" } ?: "Send logs over Tailnet") }
                if (target != null && transferId == null) {
                    TextButton(enabled = !busy && active?.fraction == null, onClick = { picking = true }) { Text("Change destination") }
                }
            }
            TextButton(enabled = !busy, onClick = { prepare {
                val uri = createRunDiagnostics(context, run, hasScreenshot && includeScreenshot)
                val share = Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                share.clipData = ClipData.newRawUri("Run diagnostics", uri)
                context.startActivity(Intent.createChooser(share, "Share run diagnostics"))
            } }) { Text("Share logs") }
        }
        (transfer?.status ?: message)?.let { Text(it) }
        if (transferId != null && transfer?.fraction == null && transfer?.status != RemoteTransfers.label("saved")) {
            TextButton(onClick = { RemoteSendActivity.open(context) }) { Text("Open Remote Send") }
        }
    }
    if (picking) DiagnosticsDestinationDialog(store, onClose = { picking = false }) { device, folder ->
        picking = false
        send(device to folder, rememberTarget = true)
    }
}

@Composable
private fun DiagnosticsDestinationDialog(store: RemoteStore, onClose: () -> Unit, select: (Device, String) -> Unit) {
    val context = LocalContext.current
    val devices by produceState<List<Device>?>(null, store) {
        value = withContext(Dispatchers.IO) { runCatching { store.devices().filter { it.canSendDiagnostics } }.getOrDefault(emptyList()) }
    }
    var device by remember { mutableStateOf<Device?>(null) }
    var folders by remember { mutableStateOf<List<String>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(device) {
        error = null
        folders = null
        val selected = device ?: return@LaunchedEffect
        try {
            folders = RemoteApi(selected.ordered().single { !it.relay }).json<Capabilities>("/v1/capabilities").folders
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            error = "Couldn’t reach ${selected.name}."
        }
    }
    AlertDialog(onDismissRequest = onClose, title = { Text("Logs destination") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            val selected = device
            if (selected != null) {
                Text(selected.name)
                when {
                    error != null -> Text(error.orEmpty())
                    folders == null -> Text("Looking up folders…")
                    folders.orEmpty().isEmpty() -> Text("Configure a save folder in Desktop Mods.")
                    else -> folders.orEmpty().forEach { folder ->
                        TextButton(onClick = { select(selected, folder) }) { Text("Send to $folder") }
                    }
                }
                TextButton(onClick = { device = null }) { Text("Choose another device") }
            } else when {
                devices == null -> Text("Looking up paired devices…")
                devices.orEmpty().isEmpty() -> {
                    Text("Pair a Tailnet device in Remote Send.")
                    TextButton(onClick = { onClose(); RemoteSendActivity.open(context) }) { Text("Open Remote Send") }
                }
                else -> devices.orEmpty().forEach { target ->
                    TextButton(onClick = { device = target }) { Text(target.name) }
                }
            }
        }
    }, confirmButton = { TextButton(onClick = onClose) { Text("Close") } })
}
