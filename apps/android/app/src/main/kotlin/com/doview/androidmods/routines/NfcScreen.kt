package com.doview.androidmods.routines

import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import com.doview.androidmods.ui.*
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*

@Composable
internal fun NfcScreen(config: ModsConfig, navigate: (String?) -> Unit, enable: (Boolean) -> Unit) {
    val book = phoneLibrary() ?: return
    val context = LocalContext.current
    val runtime = context.mods.routines
    val scope = rememberCoroutineScope()
    var active by remember { mutableStateOf(false) }
    var allowed by remember { mutableStateOf(true) }
    var editing by remember { mutableStateOf(false) }
    var previous by remember { mutableStateOf<LinkedTag?>(null) }
    var target by remember { mutableStateOf<RunTarget?>(null) }
    var picker by remember { mutableStateOf(false) }
    val available = context.reader != null
    LifecycleResumeEffect(config.nfcActionsEnabled) {
        val adapter = context.reader
        active = adapter?.isEnabled == true
        allowed = Build.VERSION.SDK_INT < 36 || adapter == null || !adapter.isTagIntentAppPreferenceSupported ||
            adapter.isTagIntentAllowed
        onPauseOrDispose {}
    }
    if (editing && config.nfcActionsEnabled && config.routinesEnabled) {
        fun close() { editing = false; target = null; previous = null }
        BackHandler { close() }
        EditTag(book, previous, target, active, { picker = true }, ::close) { replacement ->
            val oldKey = previous?.key
            scope.launch {
                try {
                    runtime.update { state ->
                        val rest = state.tags.filterNot { it.key == oldKey }
                        require(rest.none { it.key == replacement?.key })
                        state.copy(tags = rest + listOfNotNull(replacement))
                    }
                    close()
                } catch (_: Exception) { context.notice("Already linked or unable to save. Check your tags.") }
            }
        }
    } else LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Toggle("NFC Actions", config.nfcActionsEnabled, enable)
            Text("Hold an unlocked phone near a tag to run a local action or routine. Anyone can copy a tag. Use preview for sensitive actions.")
            if (!available) Text("NFC is unavailable on this device. You can still use Routines.")
            else if (!active) LinkRow("Turn on NFC") { context.open(Settings.ACTION_NFC_SETTINGS) }
            if (Build.VERSION.SDK_INT >= 36 && !allowed) LinkRow("Allow Mods to receive tags") {
                context.open(NfcAdapter.ACTION_CHANGE_TAG_INTENT_PREFERENCE)
            }
            LinkRow("Routines", if (!config.routinesEnabled) "Enable Routines first" else "Manage actions and bindings") {
                navigate(ModId.ROUTINES.id)
            }
            Button(enabled = active && config.routinesEnabled && config.nfcActionsEnabled, onClick = {
                previous = null
                picker = true
            }) { Text("Add tag") }
        }
        items(book.state.tags, key = { it.key }) { tag ->
            val mode = if (!tag.enabled) "Off" else if (tag.immediate) "Immediate" else "Preview"
            LinkRow(tag.name, (book.title(tag.target) ?: "Setup needed") + " · $mode · ${tag.cooldown}s") {
                if (!config.nfcActionsEnabled || !config.routinesEnabled) context.notice("Enable Routines and NFC Actions to edit.")
                else { previous = tag; target = tag.target; editing = true }
            }
            if (config.nfcActionsEnabled && config.routinesEnabled)
                TextButton(onClick = { previous = null; target = tag.target; editing = true }) { Text("Use this action on another tag") }
        }
    }
    if (picker) SelectTarget(book, false, { picker = false }) { target = it; picker = false; editing = true }
}

@Composable
private fun EditTag(book: PhoneLibrary, previous: LinkedTag?, target: RunTarget?, active: Boolean,
                    choose: () -> Unit, close: () -> Unit, save: (LinkedTag?) -> Unit) {
    if (target == null) return
    val context = LocalContext.current
    val plan = remember(target, book.lib) { runCatching { book.plan(target) }.getOrNull() }
    var name by remember { mutableStateOf(previous?.name ?: book.title(target).orEmpty()) }
    var enabled by remember { mutableStateOf(previous?.enabled ?: true) }
    var immediate by remember { mutableStateOf(previous?.immediate ?: false) }
    var cooldown by remember { mutableStateOf((previous?.cooldown ?: 5).toString()) }
    var writing by remember { mutableStateOf<Boolean?>(null) }
    val ready = name.isNotBlank() && cooldown.toIntOrNull() in 0..3600 && plan != null
    fun store(id: String) { save(LinkedTag(id, name.trim(), target, enabled, immediate, cooldown.toInt())) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        TextButton(onClick = close) { Text("Back to tags") }
        OutlinedTextField(name, { name = it.take(80) }, label = { Text("Tag name") }, singleLine = true)
        Toggle("Enabled", enabled) { enabled = it }
        Toggle("Run immediately", immediate) { immediate = it }
        Text(if (immediate) "Runs without a preview. Android may still ask for a permission." else "Review the steps before running.")
        OutlinedTextField(cooldown, { cooldown = it.filter(Char::isDigit).take(4) },
            label = { Text("Ignore repeat taps for 0–3600 seconds") }, singleLine = true)
        LinkRow("Change action", book.title(target) ?: "Setup needed", choose)
        if (plan != null) {
            Preview(book, plan)
            Text("Test this action before using the tag.")
            RunControls(book, target, plan)
        }
        if (previous != null) {
            Button(enabled = ready, onClick = { store(previous.key) }) { Text("Save changes") }
            Text("Replace the tag to move this link. The old tag will stop working here.")
        }
        OutlinedButton(enabled = active && ready, onClick = { writing = true }) { Text("Write a Mods tag") }
        OutlinedButton(enabled = active && ready, onClick = { writing = false }) { Text("Link without writing") }
        if (previous != null) TextButton(onClick = { save(null) }) { Text("Unlink tag") }
    }
    writing?.let { write ->
        Enroll(write, book.state.tags, previous, { writing = null }) { key ->
            writing = null
            store(key)
        }
    }
}

@Composable
private fun Enroll(write: Boolean, tags: List<LinkedTag>, prior: LinkedTag?, close: () -> Unit, done: (String) -> Unit) {
    val host = LocalContext.current.activity()
    val scope = rememberCoroutineScope()
    var first by remember { mutableStateOf<TagRead?>(null) }
    var verify by remember { mutableStateOf(false) }
    var listening by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    val token = remember { TagPolicy.newToken() }
    val step = first
    val message = when {
        verify -> "Remove the tag and scan again to verify the new contents."
        step == null -> if (write) "Hold the tag near the phone to check its contents. This first scan only reads."
            else "Scan the tag twice to check for a stable ID. Android can give links or other tag owners priority."
        !write -> "Remove the tag. Start the second scan and tap it again."
        step.used > 0 -> "Writing replaces all ${step.used} bytes on this tag. Remove it, confirm, then tap the same tag again."
        else -> "Write a random identifier to this tag? Remove it, confirm, then tap it again."
    }
    LifecycleResumeEffect(listening, step, verify) {
        val adapter = host.reader
        val guard = AtomicBoolean()
        var disposed = false
        val listeningNow = listening
        fun read(tag: Tag) {
            if (!guard.compareAndSet(false, true)) return
            scope.launch {
                if (disposed) return@launch
                try {
                    val current = withContext(Dispatchers.IO) { scanTag(tag) }
                    require(current.uid != null)
                    if (disposed) return@launch
                    val other = tags.any { it.key != prior?.key && (it.key == current.token || it.key == current.uid) }
                    if (other) { error = "This tag already has a link. Edit it from the tag list."; return@launch }
                    when {
                        verify -> {
                            require(current.uid == step?.uid && current.token == TagPolicy.token(token))
                            done(requireNotNull(current.token))
                        }
                        step == null -> {
                            if (write && !current.writable) error = "This tag is read-only. Try linking it instead."
                            else if (!write && !current.linkable && current.token == null)
                                error = "Android cannot route this type of tag directly. Use a writable Mods tag."
                            else first = current
                        }
                        !write -> {
                            val key = TagPolicy.link(step.uid, current.uid)
                            require(step.prior == current.prior)
                            done(current.token ?: key)
                        }
                        else -> {
                            require(current == step)
                            val result = withContext(Dispatchers.IO) { writeTag(tag, step, token) }
                            if (!disposed) {
                                if (result == null) verify = true else done(result)
                            }
                        }
                    }
                } catch (_: Exception) {
                    error = "Could not verify the same tag. Check that it has a stable ID, enough space and stays in range."
                } finally { listening = false }
            }
        }
        if (listening && adapter != null) runCatching { adapter.listen(host, ::read) }
            .onFailure { listening = false; error = "Turn on NFC and try again." }
        onPauseOrDispose {
            disposed = true
            if (listeningNow) runCatching { adapter?.disableReaderMode(host) }
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text(if (write) "Write tag" else "Link existing tag") },
        text = { Text(error ?: message) },
        confirmButton = {
            if (!listening) TextButton(onClick = { error = null; listening = true }) {
                Text(if (error != null) "Try again" else if (write && !verify) "Confirm write" else "Scan again")
            }
        }, dismissButton = { TextButton(onClick = close) { Text("Cancel") } })
}
