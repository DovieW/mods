package com.doview.androidmods.obsidian

import android.content.Intent
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal val optionsSaver = Saver<SyncOptions, String>(
    save = { org.json.JSONObject().also(it::write).toString() },
    restore = { SyncOptions.read(org.json.JSONObject(it)) }
)

@Composable
internal fun Toggle(label: String, value: Boolean, idle: Boolean, update: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        Switch(value, update, Modifier.semantics { contentDescription = label }, enabled = idle)
    }
}

@Composable
internal fun SyncControls(auto: Boolean, options: SyncOptions, idle: Boolean, toggle: (Boolean) -> Unit, set: (SyncOptions) -> Unit) {
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    Toggle("Automatic sync", auto, idle, toggle)
    if (auto) {
        Text("App changes require Android Mods accessibility access. They sync all vaults with these triggers enabled.")
        Toggle("When opening Obsidian", options.open, idle) { set(options.copy(open = it)) }
        Toggle("After leaving Obsidian", options.leave, idle) { set(options.copy(leave = it)) }
        Toggle("After filing a note", options.capture, idle) { set(options.copy(capture = it)) }
        Toggle("After restarting Android", options.boot, idle) { set(options.copy(boot = it)) }
        Toggle("Wi-Fi only", options.wifi, idle) { set(options.copy(wifi = it)) }
        Toggle("Wait when battery is low", options.battery, idle) { set(options.copy(battery = it)) }
        TimerSetting("Check GitHub while unlocked", options.activeMinutes, 1, idle) { set(options.copy(activeMinutes = it)) }
        if (options.activeMinutes in 1..4) Text("Frequent checks use more battery and mobile data.")
        TimerSetting("Background GitHub check", options.minutes, 15, idle) { set(options.copy(minutes = it)) }
        TimerSetting("Full sync", options.fullMinutes, 15, idle) { set(options.copy(fullMinutes = it)) }
        TimerSetting("Leave and capture delay", options.delay, 0, idle) { set(options.copy(delay = it)) }
        Text("Checks skip reading local files when GitHub is unchanged. Full sync also finds local edits. Short checks need the phone awake and Mods running.", style = MaterialTheme.typography.bodySmall)
        Text("Android can defer background work. Manual sync uses any connection.", style = MaterialTheme.typography.bodySmall)
    }
    Toggle("Review large deletions before syncing", options.reviewDeletions, idle) {
        set(options.copy(reviewDeletions = it))
    }
    Toggle("Notify on failure", options.alerts, idle) { set(options.copy(alerts = it)) }
    val context = LocalContext.current
    if (options.alerts && !context.getSystemService(android.app.NotificationManager::class.java).areNotificationsEnabled()) {
        TextButton({
            if (Build.VERSION.SDK_INT >= 33) permission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            else context.startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, context.packageName))
        }) { Text("Allow error notifications") }
    }
}

private fun date(time: Long) = DateFormat.getDateTimeInstance().format(Date(time))

@Composable
internal fun VaultDetails(client: NativeVaults, vault: NativeVault, page: String, idle: Boolean, go: (String) -> Unit) {
    val context = LocalContext.current
    val reports by client.reviews.collectAsStateWithLifecycle()
    val report = reports[vault.id]
    var query by remember { mutableStateOf("") }
    var file by remember { mutableStateOf("") }
    var auto by rememberSaveable { mutableStateOf(vault.automatic) }
    var options by rememberSaveable(stateSaver = optionsSaver) { mutableStateOf(vault.options) }
    val revisions by client.versions.collectAsStateWithLifecycle()
    val diff by client.comparison.collectAsStateWithLifecycle()
    val choices = remember(report) { mutableStateMapOf<String, Resolution>() }
    var approve by remember(report) { mutableStateOf(false) }
    val needsScan = page in listOf("Changes", "Files", "Storage")
    LaunchedEffect(page) {
        if (needsScan) client.inspect(vault, page == "Changes" && online(context) && (!vault.options.wifi || online(context, true)))
    }
    DisposableEffect(Unit) { onDispose { client.comparison.value = null; client.versions.value = emptyList() } }
    val revision by client.journal.revision.collectAsStateWithLifecycle()
    val events by produceState(emptyList<SyncEvent>(), revision) {
        if (page == "History") value = withContext(Dispatchers.IO) { client.journal.events(vault) }
    }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        if (uri != null) client.export(vault, uri)
    }
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text("${vault.name} · $page", style = MaterialTheme.typography.titleLarge) }
        if (page == "Settings") item {
            SyncControls(auto, options, idle, { auto = it }, { options = it })
            Button({ client.configure(vault, auto, options); go("") }, enabled = idle) { Text("Save settings") }
        }
        if (page == "History") {
            item {
                Text("Last 500 sync attempts on this device")
                OutlinedTextField(query, { query = it }, label = { Text("Search history") })
                TextButton({ export.launch("vault-sync.txt") }) { Text("Export times, triggers and outcomes only") }
                if (vault.time > 0) TextButton({ go("Files") }) { Text("File history and restore") }
            }
            items(events.filter { "${it.reason} ${it.message} ${date(it.time)}".contains(query, true) }) {
                Text("${date(it.time)} · ${it.reason}${it.durationLabel()}", style = MaterialTheme.typography.labelLarge)
                Text(it.message, color = if (it.ok) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error)
                HorizontalDivider()
            }
        }
        if (!needsScan) return@LazyColumn
        item {
            Row {
                TextButton({ client.inspect(vault, true) }, enabled = idle) { Text("Check GitHub") }
                TextButton({ client.inspect(vault, false) }, enabled = idle) { Text("Check offline") }
            }
            if (report?.online == false) Text("Compared with the last downloaded GitHub copy.")
        }
        if (report == null) return@LazyColumn
        if (page == "Storage") item {
            fun size(bytes: Long) = android.text.format.Formatter.formatFileSize(context, bytes)
            Text("Vault files · ${size(report.bytes)}")
            Text("Private Git history and recovery · ${size(report.gitBytes)}")
            if (report.plugin) Text("Obsidian Git detected. Disable its automatic sync on this device.", color = MaterialTheme.colorScheme.error)
            Text("Recommended ignore rules", style = MaterialTheme.typography.titleMedium)
            suggestedIgnores.forEach { rule ->
                val path = rule.drop(1)
                val tracked = report.tracked.any { it == path || path.endsWith('/') && it.startsWith(path) }
                Text(rule + if (tracked) " · already tracked" else "")
            }
            Text("Tracked files stay tracked. Adding rules changes .gitignore for everyone on the next sync.")
            OutlinedButton({ client.ignore(vault, report.files[".gitignore"]) }, enabled = idle) { Text("Add missing rules") }
        }
        if (page == "Files") {
            item {
                OutlinedTextField(query, { query = it }, label = { Text("Filter or enter an old file path") })
                TextButton({ file = query; client.history(vault, file) }, enabled = idle && query.isNotBlank()) { Text("Find deleted file") }
                if (file.isNotEmpty()) {
                    Text(file)
                    if (idle && revisions.isEmpty()) Text("No saved versions found.")
                }
            }
            items(revisions) { rev ->
                TextButton({ client.compare(vault, Change(file, report.files[file], rev.blob, rev.id)) }, enabled = idle) {
                    Text("${date(rev.whenMs)} · " + if (rev.id.startsWith("original-")) "Original before merge" else rev.id.take(8))
                }
            }
            items(report.paths.filter { it.contains(query, true) }) { path ->
                TextButton({ file = path; client.versions.value = emptyList(); client.history(vault, path) }, enabled = idle) { Text(path) }
            }
        }
        if (page == "Changes") {
            item {
                Text("${report.changes.size} pending changes")
                if (report.guard != null) Toggle("Allow the listed deletions for this sync only", approve, idle) { approve = it }
                val unresolved = report.unresolved(choices)
                val next = unresolved.firstOrNull()
                if (next != null) {
                    Text("Choose which version to keep before syncing. " + unresolved.size +
                        if (unresolved.size == 1) " conflict left." else " conflicts left.")
                    Button({ client.compare(vault, next) }, enabled = idle) { Text("Resolve next conflict") }
                } else {
                    Button({
                        client.sync(vault, choices.toMap(), if (approve) report.guard else null)
                    }, enabled = idle && (report.guard == null || approve)) { Text("Apply and sync") }
                }
            }
            items(report.changes.sortedByDescending { it.kind == "Conflict" }) { change ->
                Text(change.path)
                TextButton({ client.compare(vault, change) }, enabled = idle) {
                    val label = if (change.path in report.autoMerge && change.path !in choices) "Auto-merge" else change.kind
                    Text(label + " · " + (choices[change.path]?.choice?.name ?: "Compare"))
                }
            }
        }
    }
    diff?.let { comparison ->
        val change = comparison.change
        val rev = revisions.find { it.id == change.kind }
        var merged by remember(comparison) { mutableStateOf(comparison.local.orEmpty()) }
        fun close() { client.comparison.value = null }
        val group = bundleName(change.path)
        val attachment = change.path.startsWith(".obsidian-mods/attachments/")
        fun choose(value: Choice) {
            if (group != null) {
                report?.changes?.filter { it.kind == "Conflict" && bundleName(it.path) == group }?.forEach {
                    choices[it.path] = Resolution(it, value)
                }
            } else choices[change.path] = Resolution(change, value, if (value == Choice.MERGE) merged else "")
            close()
        }
        AlertDialog(onDismissRequest = ::close, title = { Text(change.path) }, text = {
            LazyColumn(Modifier.heightIn(max = 460.dp)) {
                item {
                    Text("Phone", style = MaterialTheme.typography.titleMedium)
                    Text(comparison.local?.take(5000) ?: if (change.phone == null) "Deleted" else "Binary or large file")
                    Text(if (rev == null) "GitHub" else date(rev.whenMs), style = MaterialTheme.typography.titleMedium)
                    Text(comparison.remote?.take(5000) ?: if (change.server == null) "Deleted" else "Binary or large file")
                    if (listOfNotNull(comparison.local, comparison.remote).any { it.length > 5000 }) Text("Preview limited to 5,000 characters.")
                    if (change.kind == "Conflict") {
                        if (group != null) Text("Applies to every conflicting file in $group.")
                        TextButton({ choose(Choice.PHONE) }) { Text(if (change.phone == null) "Use phone deletion" else "Keep phone version") }
                        TextButton({ choose(Choice.SERVER) }) { Text(if (change.server == null) "Use GitHub deletion" else "Keep GitHub version") }
                        if (group == null && !attachment && change.phone != null && change.server != null)
                            TextButton({ choose(Choice.BOTH) }) { Text("Keep both · save a phone copy") }
                        if (group == null && !attachment && !change.path.endsWith(".mdenc", true) &&
                            comparison.local != null && comparison.remote != null) {
                            OutlinedTextField(merged, { merged = it }, label = { Text("Edit merged text") }, maxLines = 8)
                            TextButton({ merged += "\n" + comparison.remote }) { Text("Append GitHub text") }
                            TextButton({ choose(Choice.MERGE) }) { Text("Use merged text") }
                        }
                    }
                    if (rev != null) {
                        Text("Replaces the phone file. The next sync publishes it.")
                        Button({ client.restore(vault, change.path, rev, change.phone); close() }, enabled = idle) { Text("Restore version") }
                    }
                }
            }
        }, confirmButton = { TextButton(::close) { Text("Close") } })
    }
}
