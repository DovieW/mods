package com.doview.androidmods.obsidian

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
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

private object VaultSyncClient {
    private val requests = mutableMapOf<String, CompletableDeferred<VaultSyncReport?>>()

    suspend fun read(context: Context): VaultSyncReport? {
        val id = UUID.randomUUID().toString()
        val result = CompletableDeferred<VaultSyncReport?>()
        requests[id] = result
        val callback = PendingIntent.getBroadcast(context, 0,
            Intent(context, VaultSyncReceiver::class.java).setAction(STATUS_ACTION)
                .setData(Uri.fromParts("mods-vault-status", id, null)),
            PendingIntent.FLAG_ONE_SHOT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))
        try {
            val request = Intent("com.termux.RUN_COMMAND").setClassName("com.termux", "com.termux.app.RunCommandService")
                .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash")
                .putExtra("com.termux.RUN_COMMAND_ARGUMENTS", arrayOf("$TERMUX_HOME/vaults-status.sh", "--mods-status"))
                .putExtra("com.termux.RUN_COMMAND_WORKDIR", TERMUX_HOME)
                .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
                .putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", callback)
            if (context.startService(request) == null) return null
            return withTimeoutOrNull(7_000) { result.await() }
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
            if (data.getInt("err", Int.MIN_VALUE) != Activity.RESULT_OK || data.getInt("exitCode", -1) != 0) return@runCatching null
            parseVaultSyncReport(data.getString("stdout").orEmpty())
        }.getOrNull()
        pending.complete(report)
    }
}

class VaultSyncReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = VaultSyncClient.receive(intent)
}

@Composable
internal fun VaultSyncScreen(enabled: Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var report by remember { mutableStateOf<VaultSyncReport?>(null) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var grant by remember { mutableStateOf(context.checkSelfPermission(TERMUX_PERMISSION) == PackageManager.PERMISSION_GRANTED) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { grant = it }
    fun refresh() {
        if (loading || !enabled) return
        grant = context.checkSelfPermission(TERMUX_PERMISSION) == PackageManager.PERMISSION_GRANTED
        if (!grant) {
            permission.launch(TERMUX_PERMISSION)
            return
        }
        loading = true
        error = null
        scope.launch {
            try {
                val updated = VaultSyncClient.read(context)
                if (updated == null) error = "Vault status unavailable. Check Termux and the installed status helper."
                else report = updated
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: RuntimeException) {
                error = "Couldn’t reach Termux. Open Termux, then refresh."
            } finally {
                loading = false
            }
        }
    }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text(if (enabled) "Read local Git status and the last recorded sync. Remote counts reflect your last fetch."
                else "Enable the Obsidian mod to view vault sync status.")
            Button(enabled = enabled && !loading, onClick = ::refresh) {
                Text(if (loading) "Reading status…" else if (grant) "Refresh" else "Allow Termux access")
            }
        }
        error?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        report?.let { current ->
            if (current.vaults.isEmpty()) item { Text("No Git vaults found in Termux’s configured vault folder.") }
            if (error != null) item { Text("Showing the previous report.") }
            items(current.vaults, key = { it.name }) { VaultStatusCard(it) }
            if (current.truncated) item { Text("Showing the first 32 vaults.") }
        }
    }
}

@Composable
private fun VaultStatusCard(vault: VaultStatus) {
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
        }
    }
}
