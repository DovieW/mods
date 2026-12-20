package com.doview.androidmods.routines

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.actions.*
import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.RunTarget
import com.doview.androidmods.mods
import com.doview.androidmods.remotesend.routineSources
import com.doview.androidmods.ui.*
import java.text.DateFormat
import java.util.Date
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal tailrec fun Context.activity(): Activity = if (this is Activity) this else (this as ContextWrapper).baseContext.activity()

@Composable
internal fun phoneLibrary(): PhoneLibrary? {
    val runtime = LocalContext.current.mods.routines
    val snapshot by runtime.snapshot.collectAsStateWithLifecycle()
    val problem by runtime.lastProblem.collectAsStateWithLifecycle()
    LaunchedEffect(runtime) {
        try { runtime.load() } catch (e: CancellationException) { throw e }
        catch (_: Exception) { runtime.lastProblem.value = "Could not read routines. Check device storage." }
    }
    problem?.let { Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error) }
    if (snapshot == null && problem == null) LinearProgressIndicator(Modifier.fillMaxWidth())
    return snapshot
}

@Composable
internal fun RunControls(book: PhoneLibrary, target: RunTarget, plan: Plan) {
    val context = LocalContext.current
    val runtime = context.mods.routines
    val scope = rememberCoroutineScope()
    val running by runtime.running.collectAsStateWithLifecycle()
    val config by context.mods.config.collectAsStateWithLifecycle()
    var code by remember(target) { mutableStateOf<String?>(null) }
    val ready = plan.resources.all { it in book.state.bindings } &&
        (target.single || plan.dependencies.none { it in book.state.disabled })
    if (!ready) Text("Setup needed. Check the bindings and enabled routines.")
    if (running == null) Button(enabled = ready && config?.routinesEnabled == true, onClick = {
        scope.launch {
            code = null
            code = runtime.run(context.activity(), target)
        }
    }) { Text("Run") }
    else OutlinedButton(onClick = { runtime.cancel() }) { Text("Cancel run") }
    code?.takeUnless { it == "ok" }?.let { Text(explain(it)) }
}

@Composable
internal fun RoutinesScreen(config: ModsConfig, navigate: (String?) -> Unit, enable: (Boolean) -> Unit) {
    val book = phoneLibrary() ?: return
    val context = LocalContext.current
    val runtime = context.mods.routines
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf<RunTarget?>(null) }
    var parameters by remember { mutableStateOf<RunTarget?>(null) }
    var actions by remember { mutableStateOf(false) }
    var history by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val current = selected
    BackHandler(enabled = current != null || history) { history = false; selected = null }
    if (history) {
        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item { TextButton(onClick = { history = false }) { Text("Back to routines") } }
            items(book.state.history) { event ->
                val report = event.result
                val name = book.lib.routines[report.id]?.name ?: book.lib.actions[report.id]?.title ?: report.id
                ElevatedCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(name, style = MaterialTheme.typography.titleMedium)
                        Text(DateFormat.getDateTimeInstance().format(Date(event.at)) + " · ${report.source} · ${report.ms} ms")
                        Text(explain(report.code))
                        for (step in report.steps)
                            Text("${book.lib.actions[step.action]?.title ?: step.action} · ${step.code} · ${step.ms} ms",
                                style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        return
    }
    if (current != null) {
        val plan = remember(book.lib, current) { runCatching { book.plan(current) }.getOrNull() }
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            TextButton(onClick = { selected = null }) { Text("Back to routines") }
            if (plan == null) { Text("This routine has changed. Choose it again."); return@Column }
            if (!current.single) Toggle("Enabled", current.id !in book.state.disabled) { active ->
                scope.launch {
                    runtime.update { it.copy(disabled = if (active) it.disabled - current.id else it.disabled + current.id) }
                }
            }
            Preview(book, plan)
            RunControls(book, current, plan)
            if (current.single) {
                var name by remember { mutableStateOf(plan.routine.name) }
                OutlinedTextField(name, { name = it.take(80) }, label = { Text("Shortcut name") }, singleLine = true)
                OutlinedButton(enabled = name.isNotBlank(), onClick = {
                    scope.launch {
                        val item = plan.routine.copy(id = "local-" + UUID.randomUUID(), name = name.trim())
                        try {
                            runtime.update { it.copy(shortcuts = it.shortcuts + item) }
                            selected = RunTarget(item.id)
                        } catch (_: Exception) { context.notice("Check the name and the number of routines.") }
                    }
                }) { Text("Save as routine") }
            } else if (book.state.shortcuts.any { it.id == current.id }) {
                TextButton(onClick = {
                    scope.launch {
                        runtime.update { it.copy(shortcuts = it.shortcuts.filterNot { item -> item.id == current.id },
                            disabled = it.disabled - current.id) }
                        selected = null
                    }
                }) { Text("Remove local routine") }
            }
        }
        return
    }
    val routines = book.lib.routines.values.filter { (it.name + " " + it.description.orEmpty()).contains(query, true) }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Toggle("Routines", config.routinesEnabled, enable) }
        item {
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), label = { Text("Find a routine") }, singleLine = true)
        }
        items(routines, key = { it.id }) { item ->
            val missing = remember(book, item) { item.inputs.isEmpty() && book.plan(RunTarget(item.id)).resources.any { it !in book.state.bindings } }
            val status = when {
                item.id in book.state.disabled -> "Disabled"
                missing -> "Setup needed"
                else -> item.description ?: if (item.steps.size == 1) "1 step" else "${item.steps.size} steps"
            }
            LinkRow(item.name, status) {
                if (item.inputs.isEmpty()) selected = RunTarget(item.id) else parameters = RunTarget(item.id)
            }
        }
        item {
            Button(onClick = { actions = true }) { Text("Browse actions") }
            LinkRow("NFC Actions", "Tap a tag to run a local action or routine") { navigate(ModId.NFC_ACTIONS.id) }
            LinkRow("Recent runs", "${book.state.history.size} of 200 stored on this phone") { history = true }
            BundleSettings(book)
        }
    }
    if (actions) SelectTarget(book, true, { actions = false }) { actions = false; selected = it }
    parameters?.let { target ->
        book.lib.routines[target.id]?.let { item ->
            Parameters(book, target, item.inputs, { parameters = null }) { parameters = null; selected = it }
        }
    }
}

@Composable
private fun BundleSettings(book: PhoneLibrary) {
    val context = LocalContext.current
    val runtime = context.mods.routines
    val scope = rememberCoroutineScope()
    var candidate by remember { mutableStateOf<Verified?>(null) }
    var device by remember { mutableStateOf<String?>(null) }
    val delivery by runtime.delivery.collectAsStateWithLifecycle()
    val config by context.mods.config.collectAsStateWithLifecycle()
    val devices by produceState<List<Pair<String,String>>>(emptyList(), config?.remoteSendEnabled) {
        value = runCatching { context.routineSources() }.getOrDefault(emptyList())
    }
    var message by remember { mutableStateOf<String?>(null) }
    val read = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            try {
                val encoded = withContext(Dispatchers.IO) {
                    require(uri.scheme == "content")
                    context.contentResolver.openInputStream(uri)!!.bufferedReader().use { reader ->
                        buildString {
                            val buffer = CharArray(4096)
                            while (true) {
                                val n = reader.read(buffer)
                                if (n < 0) break
                                require(length + n <= 384 * 1024)
                                append(buffer, 0, n)
                            }
                        }
                    }
                }
                device = null
                val verified = runtime.inspect(encoded)
                if (book.state.publisher == null) candidate = verified else runtime.accept(verified)
                message = null
            } catch (_: Exception) { message = "Could not apply this bundle. Check the publisher, platform and revision." }
        }
    }
    Text("Configuration", style = MaterialTheme.typography.titleMedium)
    Text(if (book.state.publisher == null) "Built-in and local routines" else "Revision ${book.state.revision} · ${book.state.publisher.take(12)}")
    if (book.state.syncDevice != null) {
        delivery?.let { Text(it) }
        TextButton(onClick = { scope.launch { runtime.update { it.copy(syncDevice = null) } } }) {
            Text("Stop automatic updates")
        }
    }
    for ((id, name) in devices) {
        LinkRow(if (id == book.state.syncDevice) "Refresh from $name" else "Get routines from $name",
            "Approve routine sharing in Desktop Mods. Opening Android Mods checks for signed updates.") {
            scope.launch {
                try {
                    val signed = runtime.fetch(id)
                    device = id
                    if (book.state.publisher == null) candidate = signed else runtime.accept(signed, source = id)
                    message = null
                } catch (_: Exception) {
                    message = "No valid update available. Check sharing in Desktop Mods and try Deliver again."
                }
            }
        }
    }
    if (devices.isEmpty()) LinkRow("Pair with Desktop Mods", "Allow preferences in Remote Send or import a file below.") {
        context.startActivity(routinesIntent(context).putExtra("screen", ModId.REMOTE_SEND.id))
    }
    TextButton(onClick = { read.launch(arrayOf("application/json", "application/octet-stream")) }) { Text("Import signed bundle") }
    if (book.state.publisher != null) TextButton(onClick = {
        scope.launch { runtime.update { it.copy(publisher = null, revision = 0, definitions = JsonArray(emptyList()), syncDevice = null) } }
    }) { Text("Disconnect publisher") }
    message?.let { Text(it) }
    candidate?.let { signed ->
        AlertDialog(onDismissRequest = { candidate = null }, title = { Text("Trust this publisher?") },
            text = { Text("Compare this fingerprint with Desktop Mods. Later signed revisions from this publisher can change what your linked tags run.\n\n${signed.publisher.chunked(8).joinToString(" ")}") },
            confirmButton = { TextButton(onClick = {
                candidate = null
                scope.launch {
                    runCatching { runtime.accept(signed, first = true, source = device) }
                        .onFailure { message = "Could not apply this revision." }
                }
            }) { Text("Trust and apply") } },
            dismissButton = { TextButton(onClick = { candidate = null }) { Text("Cancel") } })
    }
}
