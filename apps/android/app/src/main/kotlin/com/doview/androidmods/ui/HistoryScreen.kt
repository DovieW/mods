package com.doview.androidmods.ui

import com.doview.androidmods.settings.ProviderUse
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.media.MediaPlayer
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.paging.LoadState
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import com.doview.androidmods.actions.replayRecordingWithLive
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.dictation.Transcriber
import com.doview.androidmods.history.DictationRunEntry
import com.doview.androidmods.history.DictationRunTrace
import com.doview.androidmods.history.HistoryEntry
import com.doview.androidmods.mods
import java.io.File
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun DictationLogging(settings: DictationSettings, edit: DictationEditor) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
        Toggle("Save dictation history", settings.history) { value -> edit { it.copy(history = value) } }
        Toggle("Keep recordings", settings.saveAudio) { value -> edit { it.copy(saveAudio = value) } }
        val capture = settings.history && settings.savePasteFailureScreenshots
        ListItem(
            modifier = Modifier.toggleable(value = capture, enabled = settings.history, role = Role.Switch) { value ->
                edit { it.copy(savePasteFailureScreenshots = value) }
            },
            headlineContent = { Text("Save screenshots of paste and Auto Send failures") },
            supportingContent = { Text(if (settings.history) "Keeps the latest 12 failure screenshots on this device."
                else "Enable dictation history to save failure screenshots.") },
            trailingContent = { Switch(checked = capture, onCheckedChange = null, enabled = settings.history) },
        )
    }
}

@Composable
internal fun HistoryScreen(settings: DictationSettings, openRuns: () -> Unit) {
    val context = LocalContext.current
    val store = context.mods.history
    val scope = rememberCoroutineScope()
    var ready by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }
    var bytes by remember { mutableStateOf<Long?>(null) }
    var search by rememberSaveable { mutableStateOf("") }
    var selected by remember { mutableStateOf<HistoryEntry?>(null) }
    var delete by remember { mutableStateOf<HistoryEntry?>(null) }
    var busy by remember { mutableStateOf(false) }
    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    var includeAudio by remember { mutableStateOf(false) }
    var exportDialog by remember { mutableStateOf(false) }

    fun stopAudio() {
        player?.release()
        player = null
    }

    fun retranscribe(entry: HistoryEntry, file: File, live: Boolean) {
        if (busy) return
        stopAudio()
        busy = true
        scope.launch {
            val trace = if (settings.history) DictationRunTrace(null) else null
            trace?.step("Saved recording replayed", "History entry ${entry.id}")
            try {
                val providers = context.mods.settings
                val provider = withContext(Dispatchers.IO) {
                    if (live) providers.readOpenAi(ProviderUse.DICTATION) else providers.readFileProvider(settings)
                }
                if (live && (!provider.openAi || provider.token.isBlank())) {
                    trace?.step("Live unavailable", "OpenAI credentials are required")
                    trace?.outcome = "Transcription unavailable"
                    trace?.let { store.saveRun(it.snapshot()) }
                    context.notice("Configure OpenAI under Transcription")
                    return@launch
                }
                val text = if (live) {
                    trace?.step("Live replay submitted", "gpt-live-transcribe · ${settings.liveReplaySpeed}×")
                    replayRecordingWithLive(provider, file, settings)
                } else {
                    trace?.step("File submitted", provider.model)
                    Transcriber().transcribe(provider, file, settings)
                }
                require(text.isNotBlank())
                trace?.step("Transcript ready", "${text.length} characters")
                trace?.outcome = "Transcribed again"
                store.save(text, file.takeIf { settings.saveAudio }, run = trace?.snapshot())
                context.notice("New transcription saved")
                selected = null
                refresh++
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                trace?.let {
                    it.step("Replay failed", failure.javaClass.simpleName)
                    it.outcome = "Transcription failed"
                    runCatching { store.saveRun(it.snapshot()) }
                }
                context.notice(if (live) "Live replay failed" else "Transcription failed")
            } finally {
                busy = false
            }
        }
    }

    DisposableEffect(Unit) { onDispose { stopAudio() } }
    LaunchedEffect(refresh) {
        error = false
        try {
            store.prepare()
            bytes = store.storageBytes()
            ready = true
        } catch (_: Exception) {
            ready = false
            error = true
        }
    }

    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        if (uri != null) scope.launch {
            busy = true
            val success = runCatching { store.export(uri, includeAudio) }.isSuccess
            busy = false
            context.notice(if (success) "History exported" else "History export failed")
        }
    }
    if (!ready) {
        Column(Modifier.padding(16.dp)) {
            if (error) {
                Text("Could not open your history. Your existing history is still on this device.")
                TextButton(onClick = { refresh++ }) { Text("Retry") }
            } else LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        return
    }

    val entries = remember(search, store) { store.entries(search) }.collectAsLazyPagingItems()
    val date = remember { DateFormat.getDateInstance(DateFormat.MEDIUM) }
    val time = remember { DateFormat.getTimeInstance(DateFormat.SHORT) }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        OutlinedTextField(search, { search = it.take(256) }, Modifier.fillMaxWidth(), label = { Text("Search history") }, singleLine = true)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            bytes?.let { Text("Audio: %.1f MB".format(it / 1_000_000.0), Modifier.padding(top = 13.dp)) }
            TextButton(onClick = { exportDialog = true }, enabled = !busy) { Text("Export") }
            TextButton(onClick = openRuns) { Text("Runs") }
        }
        when {
            entries.loadState.refresh is LoadState.Error ->
                LinkRow("Could not load history", "Tap to retry", entries::retry)
            entries.loadState.refresh is LoadState.Loading && entries.itemCount == 0 ->
                LinearProgressIndicator(Modifier.fillMaxWidth())
            entries.itemCount == 0 -> Text(if (search.isBlank()) "Your dictations will appear here." else "No matching dictation.")
        }
        LazyColumn(Modifier.weight(1f)) {
            items(entries.itemCount, key = entries.itemKey(HistoryEntry::id)) { index ->
                val entry = entries[index] ?: return@items
                val day = if (entry.pinned) "Pinned" else date.format(Date(entry.createdAt))
                val previous = if (index > 0) entries.peek(index - 1) else null
                val previousDay = previous?.let { if (it.pinned) "Pinned" else date.format(Date(it.createdAt)) }
                if (day != previousDay) Text(day, Modifier.padding(top = 16.dp, bottom = 6.dp), style = MaterialTheme.typography.titleSmall)
                ListItem(
                    modifier = Modifier.clickable { stopAudio(); selected = entry },
                    headlineContent = { Text(entry.text, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    supportingContent = {
                        val state = if (entry.failed) " · Needs retry" else if (entry.audio != null) " · Audio" else ""
                        Text(time.format(Date(entry.createdAt)) + state)
                    },
                )
            }
        }
    }

    if (exportDialog) {
        AlertDialog(onDismissRequest = { exportDialog = false }, title = { Text("Export history") },
            text = { Toggle("Include retained audio", includeAudio) { includeAudio = it } },
            confirmButton = {
                TextButton(onClick = { exportDialog = false; export.launch("dictation-history.zip") }) { Text("Export") }
            }, dismissButton = { TextButton(onClick = { exportDialog = false }) { Text("Cancel") } })
    }

    selected?.let { entry ->
        val file = remember(entry.audio) { store.audioFile(entry.audio) }
        val run by produceState<DictationRunEntry?>(null, entry.id) {
            value = runCatching { store.runForTranscript(entry.id) }.getOrNull()
        }
        var inspect by remember(entry.id) { mutableStateOf(false) }
        val details = run
        if (inspect && details != null) {
            DictationRunDialog(details, onClose = { inspect = false })
        } else AlertDialog(onDismissRequest = { stopAudio(); selected = null }, title = { Text("Dictation") }, text = {
            LazyColumn {
                item { Text(entry.text) }
                entry.originalText?.let { original ->
                    item {
                        Text("Original transcript", style = MaterialTheme.typography.titleSmall)
                        Text(original)
                    }
                }
                item {
                    if (details != null) {
                        TextButton(onClick = { stopAudio(); inspect = true }) { Text("Run details") }
                    }
                    TextButton(onClick = {
                        context.getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText("Dictation", entry.text))
                    }) { Text("Copy") }
                    TextButton(onClick = {
                        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND)
                            .setType("text/plain").putExtra(Intent.EXTRA_TEXT, entry.text), null))
                    }) { Text("Share text") }
                    TextButton(onClick = {
                        scope.launch { store.pin(entry); selected = entry.copy(pinned = !entry.pinned) }
                    }) { Text(if (entry.pinned) "Unpin" else "Pin") }
                }
                if (file != null) {
                    item {
                        TextButton(onClick = {
                            if (player != null) stopAudio() else {
                                var loading: MediaPlayer? = null
                                try {
                                    loading = MediaPlayer()
                                    loading.setDataSource(file.absolutePath)
                                    loading.setOnPreparedListener { if (player === it) it.start() }
                                    loading.setOnCompletionListener { if (player === it) stopAudio() }
                                    loading.setOnErrorListener { _, _, _ -> stopAudio(); context.notice("Could not play recording"); true }
                                    player = loading
                                    loading.prepareAsync()
                                } catch (_: Exception) {
                                    if (player !== loading) loading?.release()
                                    stopAudio()
                                    context.notice("Could not play recording")
                                }
                            }
                        }) { Text(if (player == null) "Play recording" else "Stop playback") }
                        TextButton(enabled = !busy, onClick = { retranscribe(entry, file, live = false) }) {
                            Text("Transcribe again")
                        }
                        TextButton(enabled = !busy, onClick = { retranscribe(entry, file, live = true) }) {
                            Text("Transcribe with Live (${settings.liveReplaySpeed}×)")
                        }
                    }
                }
                item { TextButton(onClick = { stopAudio(); delete = entry; selected = null }) { Text("Delete") } }
            }
        }, confirmButton = { TextButton(onClick = { stopAudio(); selected = null }) { Text("Close") } })
    }
    delete?.let { entry ->
        AlertDialog(onDismissRequest = { delete = null }, title = { Text("Delete this dictation?") },
            text = { Text("This deletes the transcript and its saved recording.") },
            confirmButton = {
                TextButton(onClick = {
                    delete = null
                    scope.launch {
                        if (runCatching { store.delete(entry) }.isFailure) context.notice("Delete failed")
                        refresh++
                    }
                }) { Text("Delete") }
            }, dismissButton = { TextButton(onClick = { delete = null }) { Text("Cancel") } })
    }
}
