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
internal fun VaultSyncScreen(enabled: Boolean) {
    if (!enabled) {
        Text("Enable Obsidian to sync vaults.", Modifier.padding(16.dp))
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
    val key by client.publicKey.collectAsState()
    val list by client.vaults.collectAsState()
    val progress by client.progress.collectAsState()
    val notice by client.notice.collectAsState()
    val idle = progress == null
    LaunchedEffect(client) {
        client.progress.first { it == null }
        client.loadKey()
    }
    var input by remember { mutableStateOf("") }
    var pending by rememberSaveable { mutableStateOf<String?>(null) }
    var keyOpen by rememberSaveable { mutableStateOf(list.isEmpty()) }
    var removing by remember { mutableStateOf<NativeVault?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        val repo = pending
        pending = null
        if (tree != null && repo != null && enabled) client.clone(repo, tree)
    }
    val repo = githubRepository(input)
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("GitHub over SSH", style = MaterialTheme.typography.titleLarge)
            Text("Sync directly from Android Mods. Vault files stay visible in your file manager. Git history stays private to Mods.")
        }
        progress?.let { item { LinearProgressIndicator(Modifier.fillMaxWidth()); Text(it) } }
        notice?.let { item { Text(it, color = MaterialTheme.colorScheme.primary) } }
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
                Button(enabled = idle && repo != null, onClick = {
                    pending = repo
                    picker.launch(DocumentsContract.buildDocumentUri("com.android.externalstorage.documents",
                        "primary:$VAULT_ROOT"))
                }) { Text("Choose folder and clone") }
            }
            items(list, key = { it.id }) { item ->
                ElevatedCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(item.name, style = MaterialTheme.typography.titleMedium)
                        Text(item.repository)
                        Text(if (item.time == 0L) "Clone incomplete" else "Last sync · " + DateFormat.getDateTimeInstance().format(Date(item.time)))
                        if (item.needsAttention) Text("Background sync failed. Sync now to check.", color = MaterialTheme.colorScheme.error)
                        if (item.time > 0) {
                            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                                Text("Auto sync about every 15 minutes when online", Modifier.weight(1f))
                                Switch(checked = item.automatic, enabled = idle,
                                    onCheckedChange = { client.automatic(item, it) })
                            }
                        }
                        Row {
                            Button(onClick = { client.sync(item) }, enabled = idle) {
                                Text(if (item.time == 0L) "Retry clone" else "Sync now")
                            }
                            TextButton(onClick = { removing = item }, enabled = idle) { Text("Remove sync") }
                        }
                    }
                }
            }
        }
        item { TextButton(onClick = { legacy = true }, enabled = idle) { Text("Existing Termux vaults") } }
    }
    removing?.let { item ->
        AlertDialog(onDismissRequest = { removing = null }, title = { Text("Remove sync for ${item.name}?") },
            text = { Text("Removes the private Git history on this device. Your notes and GitHub repository stay in place. A new clone needs an empty folder.") },
            confirmButton = { TextButton(onClick = { client.forget(item); removing = null }) { Text("Remove sync") } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("Cancel") } })
    }
}
