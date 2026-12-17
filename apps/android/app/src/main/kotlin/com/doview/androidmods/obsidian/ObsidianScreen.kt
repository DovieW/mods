package com.doview.androidmods.obsidian

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilterChip
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.mods
import com.doview.androidmods.platform.ModsAccessibilityService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal const val OBSIDIAN_QUERY = "com.doview.androidmods.OBSIDIAN_QUERY"

@Composable
internal fun ObsidianScreen(
    enabled: Boolean,
    initialQuery: String = "",
    initialVault: String = "",
    copyOnly: Boolean = false,
    shared: SharedCapture? = null,
    onEnabled: ((Boolean) -> Unit)? = null,
    onClose: (() -> Unit)? = null,
    syncStatus: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val workspace = context.mods.obsidian
    val vaults by workspace.configured.collectAsStateWithLifecycle()
    val keyboard = LocalSoftwareKeyboardController.current
    var vaultFilter by rememberSaveable(initialVault) { mutableStateOf(initialVault) }
    val targetVault = vaults.singleOrNull { it.name.equals(vaultFilter, ignoreCase = true) }
    val missingVault = vaultFilter.isNotBlank() && targetVault == null
    val destinations by workspace.destinationRevision.collectAsStateWithLifecycle()
    val favorites = remember(vaults, targetVault, destinations) { workspace.savedNotes(targetVault, favorites = true) }
    val recent = remember(vaults, targetVault, destinations) { workspace.savedNotes(targetVault, favorites = false) }
    var shouldFile by rememberSaveable { mutableStateOf(shared != null) }
    var showVaults by rememberSaveable { mutableStateOf(false) }
    var text by rememberSaveable { mutableStateOf(shared?.text.orEmpty()) }
    var query by rememberSaveable(initialQuery) { mutableStateOf(initialQuery) }
    var search by remember(initialQuery) { mutableStateOf(initialQuery to 0) }
    var results by remember { mutableStateOf<VaultSearchResult?>(null) }
    var target by remember { mutableStateOf<FilingTarget?>(null) }
    var newName by rememberSaveable(initialQuery) {
        mutableStateOf(newNoteName(initialQuery)?.removeSuffix(".md").orEmpty())
    }
    var saved by remember { mutableStateOf<VaultNote?>(null) }
    var looking by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var cancelVoice by remember { mutableStateOf<(() -> Unit)?>(null) }
    DisposableEffect(Unit) {
        onDispose { cancelVoice?.invoke() }
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree != null) scope.launch {
            try {
                val vault = workspace.connect(tree)
                status = "Connected " + vault.name
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                status = failure.message ?: "Could not connect that folder."
            }
        }
    }

    fun lookup(value: String) {
        keyboard?.hide()
        query = value
        target = null
        status = null
        search = value.trim() to (search.second + 1)
    }

    LaunchedEffect(search, vaults, shouldFile, enabled, vaultFilter) {
        results = null
        if (search.first.isBlank() || vaults.isEmpty() || !enabled || missingVault) return@LaunchedEffect
        looking = true
        try {
            results = workspace.search(search.first, titleOnly = shouldFile || copyOnly, inVault = targetVault)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            status = "Vaults could not be searched."
        } finally {
            looking = false
        }
    }

    fun open(note: VaultNote) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, note.link()).setPackage("md.obsidian"))
            workspace.rememberNote(note)
        } catch (_: RuntimeException) {
            status = "Install Obsidian to open this note."
        }
    }

    fun copyLink(note: VaultNote) {
        context.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Obsidian note", note.link().toString()))
        workspace.rememberNote(note)
        status = "Note link copied"
    }

    fun file() {
        val selected = target ?: return
        if (saving || !enabled) return
        val payload = SharedCapture(text, shared?.attachments.orEmpty(), shared?.mimeType ?: "text/plain")
        keyboard?.hide()
        saving = true
        status = null
        scope.launch {
            try {
                saved = workspace.file(payload, selected).also { workspace.rememberNote(it) }
                status = "Filed in Obsidian"
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                status = failure.message ?: "Could not file this capture."
            } finally {
                saving = false
            }
        }
    }

    BackHandler(saving) { }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (onEnabled != null) item {
            ListItem(headlineContent = { Text("Obsidian actions") }, trailingContent = {
                Switch(checked = enabled, onCheckedChange = onEnabled, enabled = !saving)
            })
        }
        if (!enabled) {
            item { Text("Enable Obsidian in Android Mods to work with your vaults.") }
            return@LazyColumn
        }
        syncStatus?.let { open -> item { FilledTonalButton(onClick = open) { Text("Clone or sync a vault") } } }
        if (saved != null) {
            item {
                val note = checkNotNull(saved)
                ElevatedCard {
                    Column(Modifier.padding(16.dp)) {
                        Text("Filed in " + note.vault.name, style = MaterialTheme.typography.titleMedium)
                        Text(note.path)
                        Row {
                            TextButton(onClick = { open(note) }) { Text("Open in Obsidian") }
                            TextButton(onClick = { copyLink(note) }) { Text("Copy link") }
                            TextButton(onClick = {
                                if (onClose != null) onClose() else {
                                    text = ""
                                    target = null
                                    saved = null
                                    status = null
                                }
                            }) { Text("Done") }
                        }
                    }
                }
            }
            status?.takeIf { it != "Filed in Obsidian" }?.let { message -> item { Text(message) } }
            return@LazyColumn
        }
        if (shared == null) item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!shouldFile, { if (shouldFile) { shouldFile = false; lookup("") } }, { Text("Search notes") },
                    enabled = !saving)
                FilterChip(shouldFile, { if (!shouldFile) { shouldFile = true; lookup("") } }, { Text("File a note") },
                    enabled = !saving)
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { picker.launch(null) }, enabled = !saving) { Text("Connect existing folder") }
                if (vaults.isNotEmpty()) TextButton(onClick = { showVaults = !showVaults }, enabled = !saving) {
                    Text(if (showVaults) "Hide vaults" else "Vaults (" + vaults.size + ")")
                }
            }
        }
        if (vaults.isEmpty()) {
            item { Text("Choose each Obsidian vault folder once. Android grants access only to the folders you select.") }
            status?.let { message -> item { Text(message, color = MaterialTheme.colorScheme.error) } }
            return@LazyColumn
        }
        if (showVaults) items(vaults, key = { it.tree.toString() }) { vault ->
            ListItem(headlineContent = { Text(vault.name) }, trailingContent = {
                TextButton(onClick = {
                    scope.launch {
                        try {
                            workspace.disconnect(vault)
                            target = null
                            status = "Disconnected " + vault.name
                        } catch (failure: CancellationException) {
                            throw failure
                        } catch (_: Exception) {
                            status = "Could not disconnect " + vault.name
                        }
                    }
                }, enabled = !saving) { Text("Disconnect") }
            })
        }
        if (shouldFile || copyOnly || vaultFilter.isNotBlank()) item {
            Text("Vault", style = MaterialTheme.typography.titleSmall)
            if (missingVault) Text("$vaultFilter is not connected. Choose a connected vault to continue.")
            val choices = listOf("" to "All connected vaults") + vaults.map { it.name to it.name }
            for ((value, label) in choices) {
                TextButton(enabled = !saving, onClick = { vaultFilter = value; target = null; status = null }) {
                    Text(if (value.equals(vaultFilter, true)) "✓ $label" else label)
                }
            }
        }
        if (!missingVault && results == null && !looking) {
            for ((label, notes) in listOf("Favorites" to favorites, "Recent" to recent.filterNot { it in favorites })) {
                if (notes.isEmpty()) continue
                item { Text(label, style = MaterialTheme.typography.titleSmall) }
                items(notes, key = { label + it.uri }) { note ->
                    Row {
                        TextButton(modifier = Modifier.weight(1f), enabled = !saving, onClick = {
                            if (shouldFile) target = FilingTarget.Existing(note)
                            else copyLink(note)
                        }) { Text(note.vault.name + " / " + note.path, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        TextButton(enabled = !saving, onClick = { workspace.rememberNote(note, toggleFavorite = true) }) {
                            Text(if (note in favorites) "Unfavorite" else "Favorite")
                        }
                    }
                }
            }
        }
        if (shouldFile) item {
            OutlinedTextField(text, { text = it.take(32_000) }, Modifier.fillMaxWidth(), enabled = !saving,
                label = { Text("Text or link to file") }, minLines = 2, maxLines = 5)
            val attachments = shared?.attachments?.size ?: 0
            if (attachments != 0) Text("$attachments shared " + if (attachments == 1) "attachment" else "attachments",
                Modifier.padding(top = 8.dp))
        }
        item {
            OutlinedTextField(query, { query = it.take(500) }, Modifier.fillMaxWidth(), enabled = !saving,
                label = { Text(if (shouldFile) "Where should this go?" else "Search across vaults") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { if (query.isNotBlank()) lookup(query) }))
            Row {
                Button(onClick = { lookup(query) }, enabled = query.isNotBlank() && !saving) {
                    Text(if (shouldFile) "Find note" else "Search")
                }
                TextButton(onClick = {
                    keyboard?.hide()
                    status = null
                    cancelVoice = ModsAccessibilityService.captureText { spoken ->
                        cancelVoice = null
                        if (spoken != null) lookup(spoken)
                    }
                    if (cancelVoice == null) status = "Enable Android Mods accessibility and microphone access to dictate here."
                }, enabled = !saving && cancelVoice == null) { Text("Dictate") }
            }
        }
        if (shouldFile) item {
            if (target != null) {
                val label = when (val choice = target) {
                    is FilingTarget.Existing -> choice.note.vault.name + " / " + choice.note.path
                    is FilingTarget.New -> choice.vault.name + " / " + (newNoteName(newName) ?: newName)
                    null -> ""
                }
                Text(label, style = MaterialTheme.typography.titleMedium)
                if (target is FilingTarget.New) OutlinedTextField(newName, {
                    newName = it.take(143)
                    (target as? FilingTarget.New)?.let { target = it.copy(name = newName) }
                }, Modifier.fillMaxWidth(), enabled = !saving, label = { Text("New note name") }, singleLine = true)
                val validName = target !is FilingTarget.New || newNoteName(newName) != null
                Button(onClick = ::file, enabled = !saving && validName &&
                    (text.isNotBlank() || shared?.attachments?.isNotEmpty() == true)) { Text(if (saving) "Filing…" else "File here") }
            }
            if (target !is FilingTarget.Existing && !missingVault) {
                Text("Create a new note in", style = MaterialTheme.typography.labelLarge)
                for (vault in listOfNotNull(targetVault).ifEmpty { vaults }) TextButton(onClick = { target = FilingTarget.New(vault, newName) }, enabled = !saving) {
                    Text(vault.name)
                }
            }
        }
        status?.let { message -> item { Text(message) } }
        if (looking) item { CircularProgressIndicator(Modifier.padding(12.dp)) }
        results?.let { result ->
            if (result.incompleteVaults.isNotEmpty()) item {
                Text("Some content could not be read in " + result.incompleteVaults.joinToString() + ".",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (result.hits.isEmpty()) item { Text("No matching notes.") }
            items(result.hits, key = { it.note.uri.toString() }) { hit ->
                ElevatedCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text(hit.note.path.substringAfterLast('/'), style = MaterialTheme.typography.titleMedium)
                        Text(hit.note.vault.name + " / " + hit.note.path, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (hit.match.snippet.isNotBlank()) Text(hit.match.snippet, Modifier.padding(top = 6.dp))
                        Row {
                            if (shouldFile) {
                                TextButton(onClick = {
                                    target = FilingTarget.Existing(hit.note)
                                    status = null
                                }, enabled = !saving) { Text("Use this note") }
                            } else {
                                if (!copyOnly) TextButton(onClick = { open(hit.note) }) { Text("Open in Obsidian") }
                                TextButton(onClick = { copyLink(hit.note) }) { Text("Copy link") }
                            }
                            TextButton(enabled = !saving, onClick = { workspace.rememberNote(hit.note, toggleFavorite = true) }) {
                                Text(if (hit.note in favorites) "Unfavorite" else "Favorite")
                            }
                        }
                    }
                }
            }
        }
    }
}
