package com.doview.androidmods.obsidian

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import androidx.compose.runtime.saveable.rememberSaveable
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val TERMUX_HOME = "/data/data/com.termux/files/home"
private const val TERMUX_PERMISSION = "com.termux.permission.RUN_COMMAND"
private const val STATUS_ACTION = "com.doview.androidmods.VAULT_SYNC_RESULT"

internal data class VaultStatus(
    val name: String,
    val attempt: Long,
    val success: Long,
    val fetched: Long,
    val result: String,
    val pending: Int,
    val ahead: Int,
    val behind: Int,
    val conflicts: List<String>,
    val moreConflicts: Boolean,
)
internal data class VaultSyncReport(val vaults: List<VaultStatus>, val truncated: Boolean)

internal fun parseVaultSyncReport(stdout: String): VaultSyncReport? {
    if (stdout.length > 200_000) return null
    val lines = stdout.trimEnd('\n', '\r').lines()
    if (lines.firstOrNull() != "mods-vault-status-v1" || lines.size > 34) return null
    fun decode(encoded: String) = runCatching {
        String(Base64.getDecoder().decode(encoded), Charsets.UTF_8)
    }.getOrNull()?.takeIf { it.isNotBlank() && it.length <= 512 }
    val result = mutableListOf<VaultStatus>()
    for (line in lines.drop(1)) {
        if (line == "truncated") break
        val fields = line.split('\t')
        if (fields.size !in 9..30 || fields[0] != "vault") return null
        val name = decode(fields[1]) ?: return null
        val attempt = fields[2].toLongOrNull()?.takeIf { it in 0..253_402_300_799L } ?: return null
        val success = fields[3].toLongOrNull()?.takeIf { it in 0..253_402_300_799L } ?: return null
        val fetched = fields[4].toLongOrNull()?.takeIf { it in 0..253_402_300_799L } ?: return null
        val status = fields[5].takeIf { it in setOf("ok", "running", "unknown", "interrupted") ||
            it.matches(Regex("failed:[0-9]{1,3}")) } ?: return null
        val pending = fields[6].toIntOrNull()?.takeIf { it >= -1 } ?: return null
        val ahead = fields[7].toIntOrNull()?.takeIf { it >= -1 } ?: return null
        val behind = fields[8].toIntOrNull()?.takeIf { it >= -1 } ?: return null
        val paths = fields.drop(9)
        val conflicts = paths.filterNot { it == "-" }.map { decode(it) ?: return null }
        result.add(VaultStatus(name, attempt, success, fetched, status, pending, ahead, behind, conflicts, "-" in paths))
    }
    return VaultSyncReport(result, truncated = lines.lastOrNull() == "truncated")
}

private sealed interface Operation {
    data object Refresh : Operation
    data class Clone(val repository: String, val folder: String) : Operation
    data class Sync(val folder: String) : Operation
}

private data class CommandResult(val code: Int, val output: String)
private data class SyncState(
    val progress: String? = null,
    val report: VaultSyncReport? = null,
    val message: String? = null,
    val error: String? = null,
    val cloned: String? = null,
)

private object VaultSyncClient {
    val state = MutableStateFlow(SyncState())
    private val requests = mutableMapOf<String, CompletableDeferred<CommandResult?>>()

    // The UI can be recreated while Termux is still working. Own one operation per app.
    fun start(context: Context, operation: Operation) {
        val app = context.mods
        if (state.value.progress != null || app.config.value?.obsidianEnabled != true) return
        val progress = when (operation) {
            Operation.Refresh -> "Reading local Git status…"
            is Operation.Sync -> "Syncing ${operation.folder}…"
            is Operation.Clone -> "Cloning ${operation.folder}…"
        }
        state.value = SyncState(progress = progress)
        app.appScope.launch {
            var message: String? = null
            var cloned: String? = null
            try {
                suspend fun script(id: Int) = withContext(Dispatchers.IO) {
                    app.resources.openRawResource(id).bufferedReader().use { it.readText() }
                }
                val args = when (operation) {
                    Operation.Refresh -> null
                    is Operation.Clone -> {
                        require(validVaultFolder(operation.folder))
                        require(githubRepository("git@github.com:${operation.repository}.git") == operation.repository)
                        arrayOf("-c", script(R.raw.vault_clone), "mods-clone", operation.repository, operation.folder,
                            "/storage/emulated/0/$VAULT_ROOT")
                    }
                    is Operation.Sync -> {
                        require(validVaultFolder(operation.folder))
                        arrayOf("-c", script(R.raw.vault_sync), "mods-sync", operation.folder,
                            "/storage/emulated/0/$VAULT_ROOT")
                    }
                }
                if (args != null) {
                    val result = runCommand(app, args, 600_000)
                    if (result == null) {
                        state.value = SyncState(error = "No result from Termux. Refresh status before trying again.")
                        return@launch
                    }
                    if (result.code != 0) {
                        state.value = SyncState(error = if (operation is Operation.Clone) cloneFailure(result.code)
                            else if (result.code == 28) "Finish staged edits or resolve the Git operation before syncing."
                            else "Sync failed. Check Termux and refresh status to look for conflicts.")
                        return@launch
                    }
                    if (operation is Operation.Clone) {
                        cloned = operation.folder
                        message = "Cloned $cloned. In Obsidian, open $VAULT_ROOT/$cloned as a vault."
                    } else message = "Sync finished."
                }
                val report = runCommand(app, arrayOf("$TERMUX_HOME/vaults-status.sh", "--mods-status"), 15_000)
                    ?.takeIf { it.code == 0 }?.let { parseVaultSyncReport(it.output) }
                state.value = SyncState(report = report, message = message, cloned = cloned,
                    error = if (report == null) "Status unavailable. Check the Termux vaults-status.sh helper." else null)
            } catch (failure: CancellationException) {
                state.value = SyncState()
                throw failure
            } catch (_: Exception) {
                state.value = SyncState(message = message, cloned = cloned,
                    error = "Check Termux, Run commands permission and allow-external-apps in Termux.")
            }
        }
    }

    private suspend fun runCommand(context: Context, args: Array<String>, timeout: Long): CommandResult? {
        check(context.mods.config.value?.obsidianEnabled == true)
        val id = UUID.randomUUID().toString()
        val result = CompletableDeferred<CommandResult?>()
        requests[id] = result
        val callback = PendingIntent.getBroadcast(context, 0,
            Intent(context, VaultSyncReceiver::class.java).setAction(STATUS_ACTION)
                .setData(Uri.fromParts("mods-vault-status", id, null)),
            PendingIntent.FLAG_ONE_SHOT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))
        try {
            val request = Intent("com.termux.RUN_COMMAND").setClassName("com.termux", "com.termux.app.RunCommandService")
                .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash")
                .putExtra("com.termux.RUN_COMMAND_ARGUMENTS", args)
                .putExtra("com.termux.RUN_COMMAND_WORKDIR", TERMUX_HOME)
                .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
                .putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", callback)
            if (context.startForegroundService(request) == null) return null
            return withTimeoutOrNull(timeout) { result.await() }
        } finally {
            callback.cancel()
            requests.remove(id)
        }
    }
    fun receive(intent: Intent) {
        if (intent.action != STATUS_ACTION) return
        val id = intent.data?.schemeSpecificPart ?: return
        val pending = requests.remove(id) ?: return
        val report = runCatching {
            val data = intent.getBundleExtra("result") ?: return@runCatching null
            if (data.getInt("err", Int.MIN_VALUE) != Activity.RESULT_OK) return@runCatching null
            CommandResult(data.getInt("exitCode", -1), data.getString("stdout").orEmpty())
        }.getOrNull()
        pending.complete(report)
    }
}

class VaultSyncReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = VaultSyncClient.receive(intent)
}

@Composable
internal fun TermuxVaultScreen(enabled: Boolean) {
    val context = LocalContext.current
    val keyboard = LocalSoftwareKeyboardController.current
    val state by VaultSyncClient.state.collectAsState()
    val scope = rememberCoroutineScope()
    val workspace = context.mods.obsidian
    val connected by workspace.configured.collectAsState()
    var expected by rememberSaveable { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree != null && enabled) scope.launch {
            try {
                if (tree.authority == "com.android.externalstorage.documents" &&
                    DocumentsContract.getTreeDocumentId(tree) == "primary:$VAULT_ROOT/$expected") {
                    notice = "Connected " + workspace.connect(tree).name
                } else notice = "Select $VAULT_ROOT/$expected to connect this vault."
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                notice = "Could not connect that folder."
            }
        }
    }
    fun connect(name: String) {
        expected = name
        picker.launch(DocumentsContract.buildDocumentUri("com.android.externalstorage.documents",
            "primary:$VAULT_ROOT/$name"))
    }
    var granted by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        granted = it
        if (it) VaultSyncClient.start(context, Operation.Refresh)
        else notice = "Install Termux with the vault sync scripts and allow Run commands in Android settings."
    }
    LaunchedEffect(enabled) {
        granted = context.checkSelfPermission(TERMUX_PERMISSION) == PackageManager.PERMISSION_GRANTED
        if (enabled && granted && state.progress == null && state.message == null && state.error == null) VaultSyncClient.start(context, Operation.Refresh)
    }
    var input by remember { mutableStateOf("") }
    var adding by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(state.cloned) { if (state.cloned != null) { adding = false; input = "" } }
    val idle = state.progress == null
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!enabled) {
            item { Text("Enable Obsidian to manage vault sync.") }
            return@LazyColumn
        }
        item {
            Text("GitHub over SSH", style = MaterialTheme.typography.titleLarge)
            Text("Termux uses your SSH key. Refresh checks local files. Sync pulls updates and pushes local edits.")
        }
        notice?.let { item { Text(it) } }
        if (!granted) {
            item { Button(onClick = { permission.launch(TERMUX_PERMISSION) }) { Text("Allow Termux commands") } }
            return@LazyColumn
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { adding = !adding; notice = null }, enabled = idle) {
                    Text(if (adding) "Close" else "Clone repository")
                }
                TextButton(onClick = { notice = null; VaultSyncClient.start(context, Operation.Refresh) },
                    enabled = idle) { Text("Refresh") }
            }
        }
        state.progress?.let { item { LinearProgressIndicator(Modifier.fillMaxWidth()); Text(it) } }
        state.error?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        state.message?.let { item { Text(it) } }
        if (adding) item(key = "clone") {
            CloneForm(idle, input, { input = it }) { operation ->
                keyboard?.hide()
                VaultSyncClient.start(context, operation)
            }
        }
        state.cloned?.takeIf { name -> connected.none { it.name == name } }?.let { name ->
            item { FilledTonalButton(onClick = { connect(name) }) { Text("Connect $name to Mods") } }
        }
        state.report?.let { current ->
            if (current.vaults.isEmpty()) item { Text("No Git vaults found in $VAULT_ROOT.") }
            items(current.vaults) { vault ->
                VaultStatusCard(vault, idle, connected.none { it.name == vault.name } && vault.name != state.cloned,
                    { connect(vault.name) }, { notice = null; VaultSyncClient.start(context, Operation.Sync(vault.name)) })
            }
            if (current.truncated) item { Text("Showing the first 32 vaults.") }
        }
    }
}

@Composable
private fun CloneForm(idle: Boolean, input: String, onInput: (String) -> Unit, clone: (Operation.Clone) -> Unit) {
    var custom by rememberSaveable { mutableStateOf<String?>(null) }
    val repo = githubRepository(input)
    val name = custom ?: repo.orEmpty().substringAfter('/')
    ElevatedCard {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(input, onInput, Modifier.fillMaxWidth(), enabled = idle,
                label = { Text("GitHub URL or owner/repo") }, singleLine = true,
                isError = input.isNotBlank() && repo == null)
            OutlinedTextField(name, { custom = it }, Modifier.fillMaxWidth(), enabled = idle,
                label = { Text("Vault folder") }, singleLine = true, isError = name.isNotEmpty() && !validVaultFolder(name))
            if (name.isNotEmpty() && !validVaultFolder(name)) {
                Text("Start with a letter or number. Use up to 80 English letters, digits, spaces, periods, hyphens, underscores or apostrophes.")
            }
            Text("Internal storage / $VAULT_ROOT/$name")
            Text("Only clone trusted repositories. Existing Termux automation may sync this vault automatically.")
            Button(enabled = idle && repo != null && validVaultFolder(name),
                onClick = { clone(Operation.Clone(checkNotNull(repo), name)) }) { Text("Clone vault") }
        }
    }
}

@Composable
private fun VaultStatusCard(vault: VaultStatus, idle: Boolean, canConnect: Boolean, connect: () -> Unit, sync: () -> Unit) {
    val status = when (vault.result) {
        "ok" -> "Succeeded"
        "running" -> "Running"
        "interrupted" -> "Interrupted"
        "unknown" -> "No recorded attempt"
        else -> "Failed (exit ${vault.result.substringAfter(':')})"
    }
    val formatter = DateTimeFormatter.ofPattern("MMM d, h:mm a").withZone(ZoneId.systemDefault())
    fun time(epoch: Long) = if (epoch > 0) formatter.format(Instant.ofEpochSecond(epoch)) else "Unknown"
    fun count(number: Int) = if (number < 0) "Unknown" else number.toString()
    ElevatedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(vault.name, style = MaterialTheme.typography.titleMedium)
            Text(status + if (vault.attempt == 0L) "" else " · " + time(vault.attempt))
            Text("Last successful sync · " + time(vault.success))
            Text("Last verified fetch · " + time(vault.fetched))
            Text("Changes · ${count(vault.pending)}    Ahead · ${count(vault.ahead)}    Behind · ${count(vault.behind)}")
            if (vault.conflicts.isNotEmpty()) {
                Text("Conflicts", color = MaterialTheme.colorScheme.error)
                vault.conflicts.forEach { Text(it) }
                if (vault.moreConflicts) Text("More conflicts in this vault.")
            }
            if (validVaultFolder(vault.name)) {
                Row {
                    FilledTonalButton(onClick = sync, enabled = idle && vault.result != "running" &&
                        vault.conflicts.isEmpty() && !vault.moreConflicts) { Text("Sync now") }
                    if (canConnect) TextButton(onClick = connect, enabled = idle) { Text("Connect folder") }
                }
            }
        }
    }
}
