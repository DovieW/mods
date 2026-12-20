package com.doview.androidmods.routines

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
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
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.doview.actions.*
import com.doview.androidmods.bluetooth.*
import com.doview.androidmods.core.RunTarget
import com.doview.androidmods.mods
import com.doview.androidmods.ui.*
import dev.patrickgold.florisboard.mods.system.ModSystemSettings
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal fun PhoneLibrary.title(target: RunTarget) =
    if (target.single) lib.actions[target.id]?.title else lib.routines[target.id]?.name

@Composable
internal fun SelectTarget(book: PhoneLibrary, singleOnly: Boolean, close: () -> Unit, choose: (RunTarget) -> Unit) {
    var target by remember { mutableStateOf<RunTarget?>(null) }
    var search by remember { mutableStateOf("") }
    val selection = target
    val actions = book.lib.actions.values.filter { item ->
        (item.title + " " + item.keywords.joinToString(" ")).contains(search, ignoreCase = true)
    }
    val routines = if (singleOnly) emptyList() else book.lib.routines.values.filter {
        it.name.contains(search, ignoreCase = true)
    }
    if (selection == null) {
        AlertDialog(onDismissRequest = close, title = { Text(if (singleOnly) "Choose an action" else "Choose what runs") },
            text = {
                Column {
                    OutlinedTextField(search, { search = it }, label = { Text("Search") }, singleLine = true)
                    LazyColumn(Modifier.heightIn(max = 440.dp)) {
                        if (routines.isNotEmpty()) item { Text("Routines", Modifier.padding(top = 12.dp)) }
                        items(routines) { item -> LinkRow(item.name, item.description) { target = RunTarget(item.id) } }
                        item { Text("Actions", Modifier.padding(top = 12.dp)) }
                        items(actions) { item -> LinkRow(item.title, item.owner) { target = RunTarget(item.id, single = true) } }
                    }
                }
            }, confirmButton = { TextButton(onClick = close) { Text("Cancel") } })
        return
    }
    val types = if (selection.single) book.lib.actions.getValue(selection.id).inputs
        else book.lib.routines.getValue(selection.id).inputs
    if (types.isEmpty()) {
        LaunchedEffect(selection) { choose(selection) }
    } else Parameters(book, selection, types, { target = null }, choose)
}

@Composable
internal fun Parameters(book: PhoneLibrary, target: RunTarget, types: Map<String, String>,
                        close: () -> Unit, choose: (RunTarget) -> Unit) {
    var values by remember(target) { mutableStateOf(types.mapValues { (name, type) ->
        target.parameters[name] ?: when (type) {
            "percent" -> JsonPrimitive(40)
            "minutes" -> JsonPrimitive(60)
            "seconds" -> JsonPrimitive(300)
            "bool" -> JsonPrimitive(true)
            "device" -> JsonPrimitive("my-earbuds")
            else -> JsonPrimitive(name)
        }
    }) }
    val current = target.copy(parameters = values)
    val valid = remember(current, book.lib) { runCatching { book.plan(current) }.isSuccess }
    AlertDialog(onDismissRequest = close, title = { Text(book.title(target).orEmpty()) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                types.forEach { (name, kind) ->
                    val value = values.getValue(name)
                    if (kind == "bool") Toggle(name, value.boolean) { values = values + (name to JsonPrimitive(it)) }
                    else {
                        val ref = kind in resourceTypes
                        OutlinedTextField(value.content, {
                            values = values + (name to if (ref) JsonPrimitive(it.lowercase().take(63))
                                else it.toIntOrNull()?.let(::JsonPrimitive) ?: JsonPrimitive(""))
                        }, label = { Text(if (ref) "$name alias" else "$name ($kind)") }, singleLine = true)
                        if (ref) {
                            Text("Use a short name with lowercase letters, numbers or dashes. Choose the actual $kind in setup.")
                            book.state.bindings.keys.filter { it.startsWith("$kind:") }.forEach { key ->
                                TextButton(onClick = { values = values + (name to JsonPrimitive(key.substringAfter(':'))) }) {
                                    Text(key.substringAfter(':'))
                                }
                            }
                        }
                    }
                }
            }
        }, confirmButton = { TextButton(enabled = valid, onClick = { choose(current) }) { Text("Continue") } },
        dismissButton = { TextButton(onClick = close) { Text("Back") } })
}

@Composable
internal fun Preview(book: PhoneLibrary, plan: Plan) {
    val context = LocalContext.current
    val runtime = context.mods.routines
    val scope = rememberCoroutineScope()
    var select by remember { mutableStateOf<String?>(null) }
    var tick by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { tick++; onPauseOrDispose {} }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    Text(plan.routine.name, style = MaterialTheme.typography.titleLarge)
    plan.routine.description?.let { Text(it) }
    for ((depth, title, step) in plan.lines) {
        val params = step["parameters"]?.jsonObject.orEmpty().entries.joinToString { (key, value) ->
            key + " = " + (if (value is JsonPrimitive) value.content else value.jsonObject["result"]?.jsonPrimitive?.content)
        }
        Text(title + (if (params.isNotEmpty()) " · $params" else ""), Modifier.padding(start = (depth * 10).dp))
    }
    if (plan.requirements.isNotEmpty()) Text("Needs " + plan.requirements.joinToString { it.replace('-', ' ') })
    key(tick) {
        if ("nearby-devices" in plan.requirements && Build.VERSION.SDK_INT >= 31 && !context.nearbyAllowed())
            Button(onClick = { permissions.launch(Manifest.permission.BLUETOOTH_CONNECT) }) { Text("Allow Nearby devices") }
        if (plan.actions.any { it.id in setOf("bluetooth.connect-audio", "bluetooth.disconnect-audio",
                "bluetooth.ensure-enabled", "audio.select-media-output") } &&
            context.checkSelfPermission(HandoffBridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            Text("Android may ask you to connect or select a device. The optional Bluetooth helper can do this on supported phones.")
            if (runCatching { context.packageManager.getPackageInfo("com.termux", 0) }.isSuccess)
                OutlinedButton(onClick = { permissions.launch(HandoffBridge.PERMISSION) }) { Text("Allow Termux helper") }
        }
        if ("write-settings" in plan.requirements && !Settings.System.canWrite(context))
            LinkRow("Allow changing settings") { context.startActivity(ModSystemSettings.permissionIntent(context)) }
        if (plan.actions.any { it.owner == "notification-manager" })
            LinkRow("Notification Manager", "Check focus and notification access") {
                context.startActivity(routinesIntent(context).putExtra("screen", "notification-manager"))
            }
    }
    plan.resources.forEach { id ->
        LinkRow(id.substringAfter(':'), book.state.bindings[id]?.label ?: "Setup needed · Choose " + id.substringBefore(':')) {
            select = id
        }
    }
    select?.let { id -> BindResource(id, book.state.bindings[id], { select = null }) { binding ->
        scope.launch {
            runtime.update { it.copy(bindings = if (binding == null) it.bindings - id else it.bindings + (id to binding)) }
            select = null
        }
    } }
}

@Composable
private fun BindResource(id: String, prior: Binding?, close: () -> Unit, bind: (Binding?) -> Unit) {
    val context = LocalContext.current
    val type = id.substringBefore(':')
    var filter by remember { mutableStateOf("") }
    var path by remember { mutableStateOf(prior?.path.orEmpty()) }
    var retry by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { retry++; onPauseOrDispose {} }
    val items by produceState<List<Binding>?>(null, retry) {
        value = withContext(Dispatchers.IO) {
            when (type) {
                "app" -> context.launchableApps().map { Binding(it.first, it.second) }
                "device" -> runCatching { context.pairedAudio().map { Binding(it.address, it.label) } }.getOrDefault(emptyList())
                else -> context.mods.nativeVaults.vaults.value.map { Binding(it.id, it.name) }
            }
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text("Choose $type for " + id.substringAfter(':')) },
        text = {
            Column {
                if (type == "note") OutlinedTextField(path, { path = it.take(512) },
                    label = { Text("Path in the vault") }, singleLine = true)
                if (type == "app") OutlinedTextField(filter, { filter = it }, label = { Text("Search apps") })
                if (items == null) CircularProgressIndicator()
                else if (items.isNullOrEmpty()) {
                    if (type == "device") LinkRow("No paired audio devices", "Allow Nearby devices, turn Bluetooth on and pair your headphones.") {
                        context.open(Settings.ACTION_BLUETOOTH_SETTINGS)
                    } else Text("Configure a $type in Android Mods first.")
                }
                LazyColumn(Modifier.heightIn(max = 350.dp)) {
                    items(items.orEmpty().filter { it.label.contains(filter, ignoreCase = true) }) { item ->
                        LinkRow(item.label, if (prior?.value == item.value) "Selected" else null) {
                            if (type != "note") bind(item)
                            else if (path.isNotBlank() && !path.startsWith('/') && ".." !in path.split('/'))
                                bind(item.copy(label = item.label + " / " + path, path = path))
                            else context.notice("Choose a relative note path.")
                        }
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = close) { Text("Cancel") } },
        dismissButton = { if (prior != null) TextButton(onClick = { bind(null) }) { Text("Unlink") } })
}
