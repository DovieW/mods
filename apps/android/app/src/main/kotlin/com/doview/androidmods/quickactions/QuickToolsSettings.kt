package com.doview.androidmods.quickactions

import android.content.Intent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.ActionResolverProvider
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.core.ClipboardRetention
import com.doview.androidmods.core.OcrSettings
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ActionEvalMenu
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.notice
import com.doview.androidmods.ui.title
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun ClipboardRetentionSettings(settings: ClipboardRetention, save: (ClipboardRetention) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var duration by rememberSaveable { mutableStateOf<String?>(null) }
    var apps by rememberSaveable { mutableStateOf(false) }
    var clear by rememberSaveable { mutableStateOf(false) }
    fun label(seconds: Long?) = seconds?.let { if (it == 0L) "Immediately" else "${it / 60} min" } ?: "Forever"
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        LinkRow("Retention", label(settings.seconds)) { duration = "global" }
        LinkRow("Recognized credentials", label(settings.credentialSeconds)) { duration = "credentials" }
        LinkRow("App when captured", "Expiry rules based on where Clipboard was opened") { apps = true }
        LinkRow("Clear history") { clear = true }
    }
    if (apps) QuickAppPicker(settings.appSeconds.keys, close = { apps = false }) { app ->
        apps = false
        duration = app
    }
    duration?.let { key ->
        val value = when (key) {
            "global" -> settings.seconds
            "credentials" -> settings.credentialSeconds
            else -> settings.appSeconds[key]
        }
        var minutes by remember(key) { mutableStateOf(value?.div(60)?.toString().orEmpty()) }
        AlertDialog(onDismissRequest = { duration = null }, title = {
            Text(when (key) { "global" -> "Retention"; "credentials" -> "Recognized credentials"; else -> key })
        }, text = {
            OutlinedTextField(minutes, { minutes = it.filter(Char::isDigit).take(6) },
                label = { Text("Minutes") }, singleLine = true, supportingText = {
                    Text(if (key == "credentials") "0 deletes recognized credentials immediately."
                        else "0 deletes immediately. Leave empty to use ${if (key == "global") "Forever" else "global retention"}.")
                })
        }, confirmButton = {
            val parsed = minutes.toLongOrNull()?.takeIf { it in 0..525_600 }
            TextButton(enabled = parsed != null || (key != "credentials" && minutes.isEmpty()), onClick = {
                val seconds = parsed?.times(60)
                save(when (key) {
                    "global" -> settings.copy(seconds = seconds)
                    "credentials" -> settings.copy(credentialSeconds = requireNotNull(seconds))
                    else -> settings.copy(appSeconds = if (seconds == null) settings.appSeconds - key else settings.appSeconds + (key to seconds))
                })
                duration = null
            }) { Text("Save") }
        }, dismissButton = { TextButton(onClick = { duration = null }) { Text("Cancel") } })
    }
    if (clear) AlertDialog(onDismissRequest = { clear = false }, title = { Text("Clear clipboard history?") },
        text = { Text("Deletes all saved clips, including pins.") },
        confirmButton = { TextButton(onClick = {
            clear = false
            scope.launch {
                runCatching { context.mods.clipboardHistory.delete() }
                    .onSuccess { context.notice("Clipboard history cleared") }
                    .onFailure { context.notice("Couldn’t clear clipboard history") }
            }
        }) { Text("Clear history") } },
        dismissButton = { TextButton(onClick = { clear = false }) { Text("Cancel") } })
}

@Composable
internal fun OcrModelSettings(settings: OcrSettings, inherited: ActionResolverSettings, save: (OcrSettings) -> Unit) {
    val current = settings.resolver ?: inherited
    var model by rememberSaveable(current.model) { mutableStateOf(current.model) }
    var appPicker by rememberSaveable { mutableStateOf(false) }
    var app by rememberSaveable { mutableStateOf<String?>(null) }
    val supportsOptions = current.provider in setOf(ActionResolverProvider.OPENAI, ActionResolverProvider.CUSTOM)
    val openAiReasoning = current.model.matches(Regex("(?:gpt-[56].*|o[134].*)"))
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (settings.resolver == null) Text("Using the action details model")
        Text("Provider", style = MaterialTheme.typography.titleSmall)
        ActionEvalMenu(current.provider.title, ActionResolverProvider.entries.associate { it.name to it.title }) { id ->
            val provider = ActionResolverProvider.valueOf(id)
            save(settings.copy(resolver = current.copy(provider = provider, tier = ActionResolverTier.PROJECT),
                reasoning = null))
        }
        OutlinedTextField(model, { model = it.take(200) }, label = { Text("Vision model") }, singleLine = true)
        OutlinedButton(enabled = model.isNotBlank(), onClick = {
            save(settings.copy(resolver = current.copy(model = model.trim()), reasoning = null))
        }) { Text("Save model") }
        if (supportsOptions && (current.provider == ActionResolverProvider.CUSTOM || openAiReasoning)) {
            Text("Reasoning effort", style = MaterialTheme.typography.titleSmall)
            ActionEvalMenu(settings.reasoning ?: "Model default",
                mapOf("" to "Model default", "low" to "Low", "medium" to "Medium", "high" to "High")) {
                save(settings.copy(resolver = current, reasoning = it.ifBlank { null }))
            }
        }
        if (supportsOptions) {
            Text("Service tier", style = MaterialTheme.typography.titleSmall)
            ActionEvalMenu(current.tier.label, ActionResolverTier.entries.associate { it.name to it.label }) {
                save(settings.copy(resolver = current.copy(tier = ActionResolverTier.valueOf(it))))
            }
        }
        LinkRow("Per-app OCR prompts") { appPicker = true }
        if (settings.resolver != null) OutlinedButton(onClick = {
            save(settings.copy(resolver = null, reasoning = null))
        }) { Text("Use action details model") }
    }
    if (appPicker) QuickAppPicker(settings.appPrompts.keys, close = { appPicker = false }) {
        appPicker = false
        app = it
    }
    app?.let { pkg ->
        var prompt by rememberSaveable(pkg) { mutableStateOf(settings.appPrompts[pkg].orEmpty()) }
        AlertDialog(onDismissRequest = { app = null }, title = { Text("OCR prompt for $pkg") },
            text = { OutlinedTextField(prompt, { prompt = it.take(4000) }, label = { Text("Additional instructions") }) },
            confirmButton = { TextButton(onClick = {
                save(settings.copy(appPrompts = if (prompt.isBlank()) settings.appPrompts - pkg
                    else settings.appPrompts + (pkg to prompt.trim())))
                app = null
            }) { Text("Save") } },
            dismissButton = { TextButton(onClick = { app = null }) { Text("Cancel") } })
    }
}

@Composable
private fun QuickAppPicker(configured: Set<String>, close: () -> Unit, selected: (String) -> Unit) {
    val context = LocalContext.current
    val apps by produceState(emptyList<Pair<String, String>>()) {
        value = withContext(Dispatchers.IO) {
            val pm = context.packageManager
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
                .distinctBy { it.first }.sortedBy { it.second.lowercase() }
        }
    }
    var query by rememberSaveable { mutableStateOf("") }
    AlertDialog(onDismissRequest = close, title = { Text("Choose an app") }, text = {
        Column {
            OutlinedTextField(query, { query = it }, label = { Text("Find an app") }, singleLine = true)
            LazyColumn(Modifier.heightIn(max = 280.dp)) {
                val matching = (apps + configured.map { it to it }).distinctBy { it.first }
                    .filter { (id, label) -> id.contains(query, true) || label.contains(query, true) }
                items(matching, key = { it.first }, contentType = { "app" }) { (id, label) ->
                    LinkRow(label, detail = if (id in configured) "Configured" else null) { selected(id) }
                }
            }
        }
    }, confirmButton = { TextButton(onClick = close) { Text("Cancel") } })
}
