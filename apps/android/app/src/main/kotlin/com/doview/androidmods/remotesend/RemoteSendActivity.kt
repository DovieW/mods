package com.doview.androidmods.remotesend

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import okhttp3.RequestBody.Companion.toRequestBody
import com.doview.androidmods.core.RemoteSendButton
import com.doview.androidmods.core.RemoteSendLayout
import com.doview.androidmods.core.RemoteSendPresentation
import com.doview.androidmods.core.remotesend.*
import com.doview.androidmods.mods
import com.doview.androidmods.dictation.RemoteDictationControls
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import com.doview.androidmods.platform.ModsAccessibilityService
import com.doview.androidmods.platform.closeTransientTask
import dev.patrickgold.florisboard.app.FlorisAppActivity
import com.doview.androidmods.ui.ModsTheme
import com.doview.androidmods.ui.OverlayActionRow
import com.doview.androidmods.ui.OverlayActionStack
import com.doview.androidmods.ui.OverlayDesign
import kotlinx.coroutines.*
import java.io.IOException
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import dev.patrickgold.florisboard.R

class RemoteSendActivity : ComponentActivity() {
    private var volumeDictate: (() -> Unit)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shared = runCatching { readShare(intent) }.getOrDefault(emptyList())
        val pairingLink = if (intent.action == Intent.ACTION_VIEW) {
            intent.dataString.orEmpty()
        } else null
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            ModsTheme(config?.appearance ?: "system") {
                BackHandler(onBack = ::closeOverlay)
                val presentation = config?.remoteSendPresentation ?: RemoteSendPresentation()
                RemoteSendOverlay(presentation.layout, ::closeOverlay, ::openSettings) {
                    if (config?.remoteSendEnabled == true) {
                        RemoteSendContent(this@RemoteSendActivity, shared,
                            intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE,
                            pairingLink, presentation,
                            registerVolumeDictate = if (intent.action == QUICK_MENU_ACTION) {
                                { volumeDictate = it }
                            } else null)
                    } else {
                        Text("Enable Remote Send in Android Mods to send to your computer.")
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (intent.action == QUICK_MENU_ACTION) foregroundDock = this
    }

    override fun onPause() {
        if (foregroundDock === this) foregroundDock = null
        super.onPause()
    }

    private fun openSettings() {
        startActivity(Intent(this, FlorisAppActivity::class.java).putExtra("screen", "remote-send")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        closeOverlay()
    }

    private fun closeOverlay() = closeTransientTask()

    companion object {
        private const val QUICK_MENU_ACTION = "com.doview.androidmods.remotesend.QUICK_MENU"
        private var foregroundDock: RemoteSendActivity? = null

        internal fun handleVolumeDown(): Boolean {
            val dock = foregroundDock?.takeIf { it.hasWindowFocus() } ?: return false
            val dictate = dock.volumeDictate ?: return false
            dictate()
            return true
        }

        fun open(context: Context, fromQuickMenu: Boolean = false) {
            context.startActivity(Intent(context, RemoteSendActivity::class.java).apply {
                if (fromQuickMenu) action = QUICK_MENU_ACTION
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        }

        internal fun fromClipboard(context: Context, clip: ClipData) {
            context.startActivity(Intent(context, RemoteSendActivity::class.java).setAction(Intent.ACTION_SEND)
                .setType(clip.description.getMimeType(0)).apply { clipData = clip }
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }
    }
}

@Composable
private fun RemoteSendOverlay(layout: RemoteSendLayout, close: () -> Unit, settings: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val dock = layout == RemoteSendLayout.DOCK
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        Box(Modifier.matchParentSize()
            .background(Color.Black.copy(alpha = .32f))
            .clickable(interactionSource = null, indication = null, onClick = close))
        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 12.dp, vertical = 10.dp),
            contentAlignment = if (dock) Alignment.CenterEnd else Alignment.BottomCenter) {
            Surface(
                modifier = Modifier.widthIn(max = if (dock) 290.dp else 460.dp).fillMaxWidth()
                    .then(if (dock) Modifier.height(710.dp) else Modifier),
                shape = RoundedCornerShape(OverlayDesign.PanelRadius.dp),
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shadowElevation = 12.dp,
            ) {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("Remote Send", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                        IconButton(onClick = settings) {
                            Icon(painterResource(R.drawable.mods_overlay_settings), contentDescription = "Settings")
                        }
                        IconButton(onClick = close) {
                            Icon(painterResource(R.drawable.mods_overlay_close), contentDescription = "Close")
                        }
                    }
                    Column(Modifier.then(if (dock) Modifier.weight(1f) else Modifier.verticalScroll(rememberScrollState())),
                        verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
                }
            }
        }
    }
}

@Composable
internal fun RemoteSendManagement(history: Boolean, presentation: RemoteSendPresentation, enabled: Boolean) {
    val context = androidx.compose.ui.platform.LocalContext.current
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!enabled) Text("Remote Send is off. Turn it on in Remote Send settings to connect to a desktop.")
        RemoteSendContent(context, emptyList(), false, null, presentation, management = true, showHistory = history, enabled = enabled)
    }
}

@Composable
private fun RemoteSendButtons(
    buttons: List<RemoteSendButton>, dock: Boolean,
    content: @Composable (RemoteSendButton, Modifier) -> Unit,
) {
    if (dock) {
        OverlayActionStack {
            buttons.forEach { content(it, Modifier.fillMaxWidth()) }
        }
    } else {
        OverlayActionRow(Modifier.fillMaxWidth()) {
            buttons.forEach { content(it, Modifier.weight(1f)) }
        }
    }
}

@Composable
private fun RemoteSendChoice(
    label: String, modifier: Modifier, onClick: () -> Unit,
    enabled: Boolean = true, selected: Boolean? = null,
) {
    val colors = MaterialTheme.colorScheme
    FilledTonalButton(
        onClick = onClick,
        modifier = modifier.defaultMinSize(minHeight = OverlayDesign.PrimaryHeight.dp)
            .semantics { if (selected != null) this.selected = selected },
        enabled = enabled,
        shape = RoundedCornerShape(OverlayDesign.ControlRadius.dp),
        colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = if (selected == true) colors.primaryContainer else colors.surfaceContainerHigh,
            contentColor = colors.onSurface,
        ),
        border = if (selected == true) BorderStroke(1.dp, colors.primary) else null,
        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 12.dp),
    ) { Text(label, textAlign = TextAlign.Center) }
}

private fun readShare(intent: Intent): List<Source> {
    if (intent.action !in setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return emptyList()
    val uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
    val many = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    val clip = intent.clipData
    val typed = if (intent.action == Intent.ACTION_SEND_MULTIPLE) many else listOfNotNull(uri)
    if (typed.isNotEmpty()) return typed.takeIf { it.size <= 32 && it.all { value -> value.scheme == "content" } }
        ?.map(Source::FileUri).orEmpty()
    if (clip != null) return readClip(clip)
    return listOfNotNull(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.let(Source::Text))
}

private fun readClip(clip: ClipData): List<Source> {
    if (clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true || clip.itemCount > 32)
        return emptyList()
    return (0 until clip.itemCount).mapNotNull { index ->
        val item = clip.getItemAt(index)
        item.uri?.takeIf { it.scheme == "content" }?.let(Source::FileUri) ?: item.text?.toString()?.let(Source::Text)
    }
}

@Composable
private fun RemoteSendContent(
    context: Context, shared: List<Source>, fromShare: Boolean, pairingLink: String?,
    presentation: RemoteSendPresentation, enabled: Boolean = true, management: Boolean = false, showHistory: Boolean = false,
    registerVolumeDictate: (((() -> Unit)?) -> Unit)? = null,
) {
    val store = remember { RemoteStore(context) }
    val scope = rememberCoroutineScope()
    val transfers = remember { Mutex() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var devices by remember { mutableStateOf<List<Device>>(emptyList()) }
    var outgoing by remember { mutableStateOf<List<Outgoing>>(emptyList()) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var action by rememberSaveable { mutableStateOf(RemoteAction.PASTE) }
    var folder by rememberSaveable { mutableStateOf<String?>(null) }
    var caps by remember { mutableStateOf<Capabilities?>(null) }
    var checkingDevice by remember { mutableStateOf(false) }
    var refreshDevice by remember { mutableIntStateOf(0) }
    var pairing by rememberSaveable { mutableStateOf(false) }
    var linkedDevice by remember { mutableStateOf<Device?>(null) }
    var sources by remember { mutableStateOf(shared) }
    var message by remember { mutableStateOf(if (fromShare && shared.isEmpty()) "This share contains no supported items." else null) }
    var busy by remember { mutableStateOf<Job?>(null) }
    var queuedPastes by remember { mutableIntStateOf(0) }
    var cancelVoice by remember { mutableStateOf<(() -> Unit)?>(null) }
    val active by RemoteTransfers.active.collectAsStateWithLifecycle()
    val device = devices.find { it.pairId == selected }
    var pickDevice by remember { mutableStateOf(false) }
    var pickFolder by remember { mutableStateOf(false) }
    var configure by remember { mutableStateOf(false) }
    var retry by remember { mutableStateOf<Outgoing?>(null) }
    var preview by remember { mutableStateOf<List<String>>(emptyList()) }

    LaunchedEffect(sources) {
        preview = withContext(Dispatchers.IO) { sources.take(3).map { source ->
            when (source) {
                is Source.Text -> source.value.take(160)
                is Source.FileUri -> runCatching {
                    context.contentResolver.query(source.uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
                        null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
                }.getOrNull()?.take(120) ?: "Shared file"
            }
        } }
    }

    suspend fun reload() {
        val (paired, history, lastDeviceId) = withContext(Dispatchers.IO) {
            Triple(store.devices(), store.outgoing(), store.lastDeviceId())
        }
        devices = paired
        outgoing = history
        if (paired.none { it.pairId == selected }) {
            val fallback = paired.firstOrNull { it.pairId == lastDeviceId } ?: paired.firstOrNull()
            selected = fallback?.pairId
            action = fallback?.defaultAction ?: RemoteAction.PASTE
        }
    }

    LaunchedEffect(active?.status, active?.fraction == null) {
        if (active?.fraction == null) {
            try { reload() } catch (_: Exception) { message = "Saved destinations could not be opened." }
        }
    }
    LaunchedEffect(pairingLink) {
        if (pairingLink != null) {
            try {
                devices = withContext(Dispatchers.IO) { store.devices() }
                linkedDevice = readPairingLink(pairingLink, devices)
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                message = "Invalid or expired pairing link"
                pairing = true
            }
        }
    }
    LaunchedEffect(device, enabled, refreshDevice) {
        caps = null
        if (!enabled) return@LaunchedEffect
        val current = device ?: return@LaunchedEffect
        checkingDevice = true
        try {
            val result = current.capabilities()
            caps = result
            if (folder !in result.folders) folder = result.folders.firstOrNull()
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            folder = null
        } finally {
            checkingDevice = false
        }
    }
    DisposableEffect(Unit) { onDispose { cancelVoice?.invoke() } }

    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.size > 32) message = "Choose up to 32 files"
        else if (uris.isNotEmpty()) sources = uris.map(Source::FileUri)
    }

    fun perform(block: suspend () -> Unit) {
        if (busy != null) return
        busy = scope.launch {
            try {
                block()
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                message = (failure as? IOException)?.message ?: (failure as? IllegalArgumentException)?.message
                    ?: "Remote Send couldn’t finish. Check the destination and try again."
            } finally {
                busy = null
            }
        }
    }

    fun launchTransfer(
        items: List<Source>, target: Device, chosenAction: RemoteAction, chosenFolder: String?,
        enter: Boolean = false, selectAll: Boolean = false, fromDictation: Boolean = false,
    ) {
        store.rememberDevice(target.pairId)
        suspend fun transfer() {
            transfers.withLock {
                val staged = RemoteTransfers.stage(context, target, chosenAction, chosenFolder,
                    items, enterAfterPaste = enter, selectAllBeforePaste = selectAll) { description ->
                    scope.launch { message = description }
                }
                val idle = withTimeoutOrNull(75_000) { RemoteTransfers.active.first { it?.fraction == null }; true } == true
                message = if (idle && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
                    RemoteTransfers.start(context, staged.request.id)) "Sending to ${target.name}"
                    else "Ready in Remote Send history"
                reload()
            }
        }
        if (!fromDictation) {
            perform { transfer() }
            return
        }
        if (queuedPastes >= 8) {
            message = "Wait for the current transfers to finish"
            return
        }
        queuedPastes++
        scope.launch {
            try {
                transfer()
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                message = (failure as? IOException)?.message ?: (failure as? IllegalArgumentException)?.message
                    ?: "Remote Send couldn’t prepare the transfer"
            } finally {
                queuedPastes--
            }
        }
    }

    val dock = !management && presentation.layout == RemoteSendLayout.DOCK
    val folders = caps?.folders.orEmpty()
    val available = busy == null && active?.fraction == null && cancelVoice == null && queuedPastes == 0
    val ready = device != null && device.canSend(action) && available && (action != RemoteAction.SAVE || folder in folders)

    fun dictate(target: Device, delivery: RemoteAction, deliveryFolder: String?) {
        sources = emptyList()
        message = "Dictating for ${target.name}"
        val controls = if (delivery == RemoteAction.PASTE) RemoteDictationControls(
            supportsKeys = caps?.paste_controls == true,
            paste = { clip, selectAll ->
                readClip(clip).takeIf(List<Source>::isNotEmpty)?.let { items ->
                    launchTransfer(items, target, RemoteAction.PASTE, null, selectAll = selectAll, fromDictation = true)
                }
            },
        ) else null
        cancelVoice = ModsAccessibilityService.captureRemoteText(controls) { text ->
            cancelVoice = null
            message = null
            if (!text.isNullOrEmpty()) launchTransfer(listOf(Source.Text(text)), target, delivery, deliveryFolder,
                enter = controls?.enter == true, selectAll = controls?.selectAll == true, fromDictation = true)
        }
        if (cancelVoice == null) message = "Dictation is unavailable. Check microphone access and Dictation settings."
    }

    val dictateAtCursor by rememberUpdatedState<() -> Unit>({
        when {
            cancelVoice != null -> ModsAccessibilityService.stopRemoteText()
            device == null -> message = "Choose a device to dictate to."
            !device.canSend(RemoteAction.PASTE) -> message = "Paste is unavailable for this device."
            available -> {
                action = RemoteAction.PASTE
                dictate(device, RemoteAction.PASTE, null)
            }
        }
    })
    DisposableEffect(registerVolumeDictate != null) {
        registerVolumeDictate?.invoke { dictateAtCursor() }
        onDispose { registerVolumeDictate?.invoke(null) }
    }

    @Composable
    fun SendButton() {
        Button(enabled = ready && sources.isNotEmpty(), modifier = Modifier.fillMaxWidth().heightIn(min = OverlayDesign.PrimaryHeight.dp),
            shape = RoundedCornerShape(OverlayDesign.ControlRadius.dp),
            onClick = { device?.let { launchTransfer(sources, it, action, folder) } }) {
            Text(when (action) {
                RemoteAction.COPY -> device?.let { "Copy to ${it.name} clipboard" } ?: "Copy to clipboard"
                RemoteAction.PASTE -> device?.let { "Paste on ${it.name}" } ?: "Paste at cursor"
                RemoteAction.SAVE -> device?.let { "Save on ${it.name}" } ?: "Save to folder"
            })
        }
    }

    Column(Modifier.then(if (dock) Modifier.fillMaxHeight() else Modifier),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.then(if (dock) Modifier.weight(1f).verticalScroll(rememberScrollState()) else Modifier),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!showHistory && device != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) {
                        Surface(onClick = { pickDevice = true }, enabled = available, modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(OverlayDesign.ControlRadius.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                            Row(Modifier.heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(device.name, style = MaterialTheme.typography.titleMedium,
                                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(when {
                                        checkingDevice -> "Checking connection…"
                                        caps?.online == true -> "Connected"
                                        caps != null -> "Offline"
                                        else -> "Connection unverified"
                                    },
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        style = MaterialTheme.typography.bodySmall)
                                }
                                Text("Change", Modifier.padding(start = 8.dp),
                                    color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                            }
                        }
                        DropdownMenu(expanded = pickDevice, onDismissRequest = { pickDevice = false }) {
                            devices.forEach {
                                DropdownMenuItem(text = { Text(it.name) }, onClick = {
                                    selected = it.pairId
                                    action = it.defaultAction
                                    if (!management) store.rememberDevice(it.pairId)
                                    pickDevice = false
                                })
                            }
                        }
                    }
                }
                if (management) {
                    Text(listOfNotNull(if (device.hasDirect) "Direct" else null, if (device.hasRelay) "Relay" else null,
                        "${device.approved.size} allowed").joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(onClick = { configure = true }, enabled = busy == null) { Text("Device settings") }
                } else {
                    if (!fromShare) {
                        Text("From this phone", style = MaterialTheme.typography.titleSmall)
                        RemoteSendButtons(presentation.buttons(input = true), dock) { button, modifier ->
                            RemoteSendChoice(button.label, modifier, enabled = if (button == RemoteSendButton.DICTATE) ready else available,
                                onClick = {
                                    when (button) {
                                        RemoteSendButton.DICTATE -> dictate(device, action, folder)
                                        RemoteSendButton.CLIPBOARD -> {
                                            val clip = if (context.mods.profilePrivacy.allowed()) context.getSystemService(ClipboardManager::class.java).primaryClip else null
                                            sources = clip?.let(::readClip).orEmpty()
                                            message = if (sources.isEmpty()) "No shareable clipboard items" else null
                                        }
                                        RemoteSendButton.FILES -> files.launch(arrayOf("*/*"))
                                        else -> Unit
                                    }
                                })
                        }
                    }
                    if (!fromShare) {
                        HorizontalDivider()
                        Text("On ${device.name}", style = MaterialTheme.typography.titleSmall)
                    }
                    RemoteSendButtons(presentation.buttons(input = false), dock) { button, modifier ->
                        val choice = when (button) {
                            RemoteSendButton.COPY -> RemoteAction.COPY
                            RemoteSendButton.PASTE -> RemoteAction.PASTE
                            RemoteSendButton.SAVE -> RemoteAction.SAVE
                            else -> error("Expected a delivery button")
                        }
                        RemoteSendChoice(button.label, modifier, { action = choice }, available && device.canSend(choice), action == choice)
                    }
                    if (action == RemoteAction.SAVE) {
                        when {
                            checkingDevice -> Text("Checking desktop folders…")
                            caps == null -> OutlinedButton(onClick = { refreshDevice++ }, enabled = busy == null,
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Retry desktop connection") }
                            folders.isEmpty() -> Text("No save folders configured on this desktop.")
                            else -> Box {
                                OutlinedButton(enabled = busy == null, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                                    onClick = { pickFolder = true }) { Text(folder ?: "Choose a desktop folder") }
                                DropdownMenu(expanded = pickFolder, onDismissRequest = { pickFolder = false }) {
                                    folders.forEach {
                                        DropdownMenuItem(text = { Text(it) }, onClick = { folder = it; pickFolder = false })
                                    }
                                }
                            }
                        }
                    }
                    if (sources.isNotEmpty()) {
                        Surface(shape = RoundedCornerShape(OverlayDesign.ControlRadius.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                preview.forEach { Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                                if (sources.size > preview.size) Text("${sources.size} items selected",
                                    style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        if (!dock) SendButton()
                    }
                }
            }
            if (!showHistory && (management || devices.isEmpty())) {
                Button(enabled = enabled && busy == null, onClick = { pairing = true },
                    modifier = Modifier.fillMaxWidth().heightIn(min = OverlayDesign.PrimaryHeight.dp)) { Text("Pair a device") }
            }

            message?.let { Text(it) }
            if (cancelVoice != null) OutlinedButton(onClick = { cancelVoice?.invoke(); cancelVoice = null }) { Text("Cancel recording") }
            if (busy != null) OutlinedButton(onClick = { busy?.cancel() }) { Text("Cancel preparation") }
            active?.let { value ->
                Text(value.status)
                value.fraction?.let { LinearProgressIndicator(progress = { it }, modifier = Modifier.fillMaxWidth()) }
                if (value.fraction != null) OutlinedButton(onClick = { perform {
                    message = RemoteTransfers.cancel(context, withContext(Dispatchers.IO) { store.read(value.id) })
                    reload()
                } }) { Text("Cancel send") }
            }

            if (showHistory) {
                if (outgoing.isEmpty()) Text("No sends yet")
                for (record in outgoing) {
                    val name = devices.find { it.pairId == record.pairId }?.name ?: "Destination"
                    Text(listOfNotNull(name, record.route, RemoteTransfers.label(record.state)).joinToString(" · "))
                    if (enabled && !record.commitStarted && record.state in setOf("ready", "uploading")) TextButton(enabled = busy == null && active?.fraction == null,
                        onClick = { RemoteTransfers.start(context, record.request.id) }) { Text("Resume send") }
                    if (enabled && record.state in setOf("expired", "failed", "outcome_unknown") &&
                        record.parts > 0 && java.io.File(store.directory(record.request.id), "1").exists()) {
                        TextButton(enabled = busy == null && active?.fraction == null, onClick = { retry = record }) { Text("Send again") }
                    }
                    if (enabled && record.state in setOf("queued", "received", "uploading", "unconfirmed")) TextButton(onClick = { perform {
                        message = RemoteTransfers.refresh(context, record)
                        reload()
                    } }) { Text("Check delivery") }
                    if (enabled && record.state in setOf("queued", "uploading")) TextButton(onClick = { perform {
                        message = RemoteTransfers.cancel(context, record)
                        reload()
                    } }) { Text("Cancel transfer") }
                }
            }

        }
        if (dock) SendButton()
    }

    retry?.let { record ->
        AlertDialog(onDismissRequest = { retry = null }, title = { Text("Send again?") },
            text = { Text(if (record.state == "outcome_unknown") "The previous send may have reached the desktop. This starts a separate send."
                else "This creates a new transfer from the item saved on this phone.") },
            confirmButton = { TextButton(onClick = {
                retry = null
                perform {
                    val staged = RemoteTransfers.newAttempt(context, record)
                    if (!RemoteTransfers.start(context, staged.request.id)) message = "Ready to resume"
                    reload()
                }
            }) { Text("Send again") } },
            dismissButton = { TextButton(onClick = { retry = null }) { Text("Cancel") } })
    }

fun pair(invitation: Device) = perform {
        message = null
        val previous = withContext(Dispatchers.IO) { store.devices().find { it.pairId == invitation.pairId } }
        val paired = confirmPairing(invitation, previous)
        withContext(Dispatchers.IO) {
            store.update { items ->
                check(items.find { it.pairId == paired.pairId } == previous)
                if (previous == null) items + paired else items.map { if (it == previous) paired else it }
            }
        }
        selected = paired.pairId
        action = paired.defaultAction
        store.rememberDevice(paired.pairId)
        reload()
        linkedDevice = null
        pairing = false
        message = "Paired with ${paired.name}"
    }

    linkedDevice?.let { pending ->
        val previous = devices.firstOrNull { it.pairId == pending.pairId }
        ReviewInvitation(pending, previous, busy != null, message, ::pair, close = {
            linkedDevice = null
            message = null
        })
    }

    fun review(text: String, relay: Boolean) {
        message = null
        linkedDevice = runCatching { readInvitation(text, relay, known = devices) }.getOrNull()
        if (linkedDevice == null) message = "Invalid or expired invitation. Check the selected device and request a new code."
        else pairing = false
    }

    if (pairing) PairDialog(
        waiting = busy != null,
        close = { if (busy == null) pairing = false },
        pair = ::review,
        pasteAndPair = { relay ->
            val clipboard = if (context.mods.profilePrivacy.allowed()) context.getSystemService(ClipboardManager::class.java).primaryClip else null
            val code = clipboard?.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text
            if (code.isNullOrBlank()) message = "Copy an invitation code first." else review(code.toString(), relay)
        },
        error = message,
    )

    var pendingSettings by remember(device) { mutableStateOf<PreferenceReview?>(null) }
    if (configure && device != null) DeviceDialog(device, busy != null, enabled, close = { configure = false }, save = { updated ->
        perform {
            withContext(Dispatchers.IO) { store.replace(device, updated.copy(mode = device.mode)) }
            configure = false
            action = updated.defaultAction
            reload()
            message = "Device settings saved"
            if (updated.hasRelay && updated.mode != device.mode) {
                val mode = updated.mode.name.lowercase()
                RemoteApi(updated.routes.single { it.relay }).request("/v1/delivery", "POST",
                    buildJsonObject { put("mode", mode) }.toString().toRequestBody(RemoteApi.JSON))
                withContext(Dispatchers.IO) { store.replace(updated.copy(mode = device.mode), updated) }
                reload()
            }
        }
    }, remove = {
        perform {
            if (active?.id in outgoing.filter { it.pairId == device.pairId }.map { it.request.id }) RemoteTransfers.stopAndJoin()
            withContext(Dispatchers.IO) { store.remove(device.pairId) }
            selected = null
            reload()
            configure = false
            message = "Removed locally · contacting paired routes…"
            message = if (device.disconnect()) "Device revoked" else "Removed locally. Revoke any offline routes on Desktop Mods."
        }
    }, test = {
        perform {
            configure = false
            caps = device.capabilities()
            message = if (caps?.online == true) "Desktop reached" else "Desktop is offline"
        }
    }, fetch = {
        perform {
            configure = false
            message = "Checking for shared preferences…"
            val review = withContext(Dispatchers.IO) { device.preferences() }
            if (review.snapshot.created_at <= device.lastPreferences) message = "No newer preferences"
            else {
                pendingSettings = review
                message = null
            }
        }
    })

    pendingSettings?.let { review ->
        if (device != null) PreferenceDialog(device, review.snapshot, { pendingSettings = null }) {
            pendingSettings = null
            perform {
                val snapshot = review.snapshot
                withContext(Dispatchers.IO) {
                    check(store.devices().contains(device) && "preferences" in device.approved &&
                        snapshot.created_at > device.lastPreferences && review.expires > System.currentTimeMillis() / 1000)
                    context.mods.settings.edit { snapshot.settings.merge(it) }
                    store.replace(device, device.copy(lastPreferences = snapshot.created_at))
                }
                reload()
                message = "Preferences saved · choose models under Models and providers"
            }
        }
    }
}

@Composable
private fun PairDialog(
    waiting: Boolean, close: () -> Unit, pair: (String, Boolean) -> Unit,
    pasteAndPair: (Boolean) -> Unit, error: String?,
) {
    var invite by remember { mutableStateOf("") }
    var relay by rememberSaveable { mutableStateOf(false) }
    AlertDialog(onDismissRequest = close, title = { Text("Pair Desktop Mods") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Get an invitation from Devices in Desktop Mods. It includes the available routes.")
            OutlinedTextField(invite, { invite = it.take(8192) }, label = { Text("Desktop invitation") },
                visualTransformation = PasswordVisualTransformation(), minLines = 2, maxLines = 3)
            Text("For older invitations", style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(selected = !relay, onClick = { relay = false }, label = { Text("Tailnet") })
                FilterChip(selected = relay, onClick = { relay = true }, label = { Text("NAS relay") })
            }
            OutlinedButton(enabled = !waiting, onClick = { pasteAndPair(relay) }) { Text("Paste and review") }
            error?.let { Text(it) }
        }
    }, confirmButton = {
        TextButton(enabled = invite.isNotBlank() && !waiting, onClick = { pair(invite, relay) }) { Text("Review") }
    }, dismissButton = { TextButton(onClick = close) { Text("Close") } })
}
