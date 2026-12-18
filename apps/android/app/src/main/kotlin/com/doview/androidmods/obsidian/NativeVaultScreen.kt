package com.doview.androidmods.obsidian

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.*
import android.text.format.DateUtils
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.mods
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.flow.first

@Composable
internal fun VaultSyncScreen(enabled: Boolean, onEnabled: ((Boolean) -> Unit)? = null) {
    if (!enabled) {
        ListItem(headlineContent = { Text("Enable Obsidian") }, trailingContent = {
            if (onEnabled != null) Switch(false, onEnabled) else Text("Off")
        })
        return
    }
    var page by rememberSaveable { mutableStateOf("") }
    var vaultId by rememberSaveable { mutableStateOf("") }
    BackHandler(page.isNotBlank()) { page = "" }
    if (page == "Search" || page == "File") {
        Column {
            TextButton(onClick = { page = "" }) { Text("Back to vaults") }
            ObsidianScreen(true, filing = page == "File")
        }
        return
    }
    var legacy by rememberSaveable { mutableStateOf(false) }
    if (legacy) {
        BackHandler { legacy = false }
        Column {
            TextButton(onClick = { legacy = false }) { Text("Back to native sync") }
            TermuxVaultScreen(true)
        }
        return
    }
    val context = LocalContext.current
    val client = context.mods.nativeVaults
    val key by client.publicKey.collectAsStateWithLifecycle()
    val list by client.vaults.collectAsStateWithLifecycle()
    val progress by client.progress.collectAsStateWithLifecycle()
    val notice by client.notice.collectAsStateWithLifecycle()
    val idle = progress == null
    LaunchedEffect(client) {
        client.progress.first { it == null }
        client.loadKey()
    }
    var input by remember { mutableStateOf("") }
    var pending by rememberSaveable { mutableStateOf<String?>(null) }
    var keyOpen by rememberSaveable { mutableStateOf(list.isEmpty()) }
    val selected = list.find { it.id == vaultId }
    var auto by rememberSaveable { mutableStateOf(true) }
    var options by rememberSaveable(stateSaver = optionsSaver) { mutableStateOf(SyncOptions()) }
    var customize by rememberSaveable { mutableStateOf(false) }
    var removing by remember { mutableStateOf<NativeVault?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        val repo = pending
        pending = null
        if (tree != null && repo != null && enabled) {
            client.clone(repo, tree, auto, options)
            page = ""
            input = ""
            customize = false
            auto = true
            options = SyncOptions()
        }
    }
    val repo = githubRepository(input)
    fun go(item: NativeVault, destination: String) {
        vaultId = item.id
        page = destination
        client.notice.value = null
    }
    Column(Modifier.fillMaxSize()) {
        if (page.isNotEmpty()) TextButton(onClick = { page = "" }) { Text("Back to vaults") }
        progress?.let {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            Text(it, Modifier.padding(horizontal = 16.dp))
        }
        notice?.let { message ->
            ListItem(headlineContent = { Text(message) }, trailingContent = {
                TextButton({ client.notice.value = null }) { Text("Dismiss") }
            })
        }
        if (page.isNotEmpty() && page != "Add" && selected != null) {
            key(selected.id, page) { VaultDetails(client, selected, page, idle) { go(selected, it) } }
        } else key(page) {
            LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (page != "Add") {
                item {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("Vaults", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                        if (list.any { it.time > 0 }) FilledTonalButton({ client.manual() }, enabled = idle) { Text("Sync all") }
                    }
                }
                items(list, key = { it.id }) { vault ->
                    VaultCard(client, vault, idle, { go(vault, it) }, { removing = vault })
                }
                item {
                    if (list.isEmpty()) Text("Connect a local folder to search and file notes, or clone a GitHub repository to sync.")
                    Button({ page = "Add"; keyOpen = list.isEmpty() }, Modifier.fillMaxWidth(), enabled = idle) {
                        Text("Add vault")
                    }
                    Row {
                        TextButton({ page = "Search" }) { Text("Search notes") }
                        TextButton({ page = "File" }) { Text("File a note") }
                    }
                    TextButton({ page = "Search" }) { Text("Manage local folders") }
                    TextButton({ page = "Add"; keyOpen = true }) { Text("GitHub SSH key") }
                    TextButton({ legacy = true }) { Text("Existing Termux vaults") }
                    if (onEnabled != null) Toggle("Enable Obsidian", enabled, idle, onEnabled)
                }
            } else {
                item {
                    ElevatedCard(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (key == null) {
                                Text("Set up this device", style = MaterialTheme.typography.titleMedium)
                                Text("Create a key once. The private key stays in Android Keystore.")
                                Button(onClick = { keyOpen = true; client.createKey() }, enabled = idle) { Text("Create SSH key") }
                            } else {
                                TextButton(onClick = { keyOpen = !keyOpen }) {
                                    Text(if (keyOpen) "Hide SSH setup" else "Manage GitHub SSH key")
                                }
                                if (keyOpen) {
                                    Text("Add the public key to GitHub once. Choose Authentication Key, paste the key and save it.")
                                    Button(onClick = {
                                        context.getSystemService(ClipboardManager::class.java)
                                            .setPrimaryClip(ClipData.newPlainText("Android Mods public key", key))
                                        client.notice.value = "Public key copied."
                                        try {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/settings/ssh/new")))
                                        } catch (_: android.content.ActivityNotFoundException) {
                                            client.notice.value = "Public key copied. In GitHub settings, open SSH and GPG keys."
                                        }
                                    }) { Text("Copy public key and open GitHub") }
                                    FilledTonalButton({ client.testKey() }, enabled = idle) { Text("Test SSH connection") }
                                    Text("To revoke access, remove this key in GitHub settings.")
                                }
                            }
                        }
                    }
                }
                if (key != null) {
                    item {
                        Text("Clone a vault", style = MaterialTheme.typography.titleMedium)
                        OutlinedTextField(input, { input = it }, Modifier.fillMaxWidth(), enabled = idle,
                            label = { Text("GitHub URL or owner/repo") }, singleLine = true,
                            isError = input.isNotBlank() && repo == null)
                        Text("Choose an empty folder. Sync publishes edits, deletions and new files, including settings and attachments unless ignored.")
                        repo?.let { Text("Suggested folder · " + it.substringAfter('/')) }
                        Text("Turn off other sync tools for this folder. Review ignore rules after cloning.")
                        if (customize) SyncControls(auto, options, idle, { auto = it }, { options = it })
                        else {
                            Text("Auto sync on open, after leaving or filing, and every 15 minutes. App changes need accessibility access.")
                            TextButton({ customize = true }) { Text("Customize sync and alerts") }
                        }
                        Button(enabled = idle && repo != null, onClick = {
                            pending = repo
                            picker.launch(client.parent())
                        }) { Text("Choose folder and clone") }
                    }
                }
            }
            }
        }
    }
    removing?.let { item ->
        AlertDialog(onDismissRequest = { removing = null }, title = { Text("Remove sync for ${item.name}?") },
            text = { Text("Removes the private Git history on this device. Your notes and GitHub repository stay in place. A new clone needs an empty folder.") },
            confirmButton = { TextButton(onClick = { client.forget(item); removing = null }) { Text("Remove sync") } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("Cancel") } })
    }
}

@Composable
private fun VaultCard(client: NativeVaults, item: NativeVault, idle: Boolean, go: (String) -> Unit, remove: () -> Unit) {
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    val ready = item.time > 0
    val issue = item.issue
    val setup by client.lastSetup.collectAsStateWithLifecycle()
    ElevatedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(item.name, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                Box {
                    TextButton({ menu = true }, Modifier.semantics { contentDescription = "More actions for ${item.name}" }) { Text("•••") }
                    DropdownMenu(menu, { menu = false }) {
                        @Composable fun option(label: String, action: () -> Unit) {
                            DropdownMenuItem({ Text(label) }, {
                                menu = false
                                runCatching(action).onFailure { client.notice.value = "Could not open $label on this device." }
                            }, enabled = idle)
                        }
                        if (ready) {
                            option("Sync settings") { go("Settings") }
                            option(if (item.automatic) "Pause auto sync" else "Resume auto sync") {
                                client.configure(item, !item.automatic, item.options)
                            }
                            option("File history and restore") { go("Files") }
                            option("Storage and ignore rules") { go("Storage") }
                            option("Add home screen shortcut") { pin(context, item) }
                        }
                        option("Open folder") {
                            val uri = DocumentsContract.buildDocumentUriUsingTree(item.tree, DocumentsContract.getTreeDocumentId(item.tree))
                            context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, DocumentsContract.Document.MIME_TYPE_DIR)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                        }
                        option("Open on GitHub") { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/${item.repository}"))) }
                        option("Remove sync", remove)
                    }
                }
            }
            Text(item.repository, style = MaterialTheme.typography.bodyMedium)
            Text(when {
                issue.isNotBlank() -> issue
                !ready -> "Clone incomplete"
                item.pending -> "Pending changes"
                else -> "Last synced " + DateUtils.getRelativeTimeSpanString(item.time)
            }, color = if (issue.isNotBlank()) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            if (ready && setup == item.id) TextButton({
                client.lastSetup.value = null
                go("Storage")
            }) { Text("Review recommended ignore rules") }
            if (ready && item.options.alerts && !context.getSystemService(android.app.NotificationManager::class.java).areNotificationsEnabled())
                TextButton({ go("Settings") }) { Text("Allow error notifications") }
            if (ready) Text(if (item.automatic) "Auto sync on" else "Auto sync paused", style = MaterialTheme.typography.labelMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (ready) Button({ openVault(context, item) }) { Text("Open vault") }
                FilledTonalButton({ client.sync(item) }, enabled = idle) { Text(if (ready) "Sync now" else "Retry clone") }
            }
            Row {
                if (ready) TextButton({ go("Changes") }, enabled = idle) { Text("Review changes") }
                TextButton({ go("History") }) { Text("History") }
            }
        }
    }
}
