package com.doview.androidmods.notifications

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.doview.androidmods.core.sharedModels
import com.doview.androidmods.mods
import com.doview.androidmods.ui.LinkRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl

@Composable
internal fun PrivacyPage(ui: NoticeUi) {
    var picking by remember { mutableStateOf<String?>(null) }
    var delete by remember { mutableStateOf(false) }
    var retention by remember { mutableStateOf<Int?>(null) }
    val state = ui.local
    if (picking != null) {
        val history = picking == "Skip completely"
        AppPicker(ui, picking!!, if (history) state.excluded else state.noAi, dismiss = { picking = null }) { selected ->
            ui.runtime.change { if (history) it.copy(excluded = selected) else it.copy(noAi = selected) }
            picking = null
        }
    }
    if (delete) ConfirmDelete("Delete notification history?", "This removes all saved notifications and catch-ups on this device. Your rules and settings stay in place.",
        { delete = false }) {
        ui.runtime.remove { clearHistory() }
        delete = false
    }
    retention?.let { days ->
        AlertDialog(onDismissRequest = { retention = null }, title = { Text("Keep $days days?") },
            text = { Text("Older history and affected summaries will be removed when the listener is running. This can’t be undone.") },
            confirmButton = { TextButton(onClick = {
                ui.runtime.change { it.copy(retentionDays = days, expireDue = 0) }
                retention = null
            }) { Text("Apply") } }, dismissButton = { TextButton(onClick = { retention = null }) { Text("Cancel") } })
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            Heading("On this device")
            Hint("History and summaries are saved in app storage on this device. No cloud backup or sync. Sensitive codes are filtered when recognized, but detection isn’t perfect.")
            LinkRow("Skip completely", state.excluded.size.toString() + " apps · no new history, filtering or AI") { picking = "Skip completely" }
            LinkRow("Exclude from AI", state.noAi.size.toString() + " apps · keep local history") { picking = "Exclude from AI" }
            Hint("Changes apply to future processing. Old entries and summaries remain until deleted. A request already sent can’t be recalled.")
            HorizontalDivider()
        }
        item { SummarySettings(ui) }
        item {
            HorizontalDivider()
            Heading("Keep history")
            ActionRow {
                for (days in listOf(null, 7, 30, 90, 365)) {
                    FilterChip(days == state.retentionDays, {
                        if (days == null) ui.runtime.change { it.copy(retentionDays = null) }
                        else if (days != state.retentionDays) retention = days
                    }, { Text(days?.let { "$it days" } ?: "Until I delete it") })
                }
            }
            ActionRow {
                TextButton(onClick = { delete = true }) { Text("Delete all history and catch-ups", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
}

@Composable
private fun SummarySettings(ui: NoticeUi) {
    val context = LocalContext.current
    val current = ui.local.summary
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { refresh++; onPauseOrDispose {} }
    val sources by produceState<List<SummarySource>?>(null, refresh, current) {
        value = withContext(Dispatchers.IO) { context.mods.settings.summarySources() }
    }
    Heading("Automatic AI summaries")
    val options = sources ?: return LinearProgressIndicator(Modifier.fillMaxWidth())
    val saved = options.find { current != null && it.matches(current) }
    val authorized = saved?.granted == true
    Hint(when {
        current == null -> "Off. Catch-ups work without AI."
        !authorized -> "Paused. Review the provider and grant summary access again."
        else -> "On · " + saved.label + " · " + current.model
    })
    if (current != null) ActionRow {
        OutlinedButton(onClick = { ui.runtime.disableSummaries() }) { Text("Turn off summaries") }
    }
    Hint("After setup, each catch-up sends eligible app names, senders, titles and text to your selected provider. This includes new apps unless excluded. Provider charges and data policies apply. Originals are always available locally.")
    if (options.isEmpty()) Hint("Add an HTTPS provider with a text model to get started.")
    else {
        var selected by remember(current) { mutableStateOf(saved?.store?.name ?: if (current == null) options.singleOrNull()?.store?.name else null) }
        val source = options.find { it.store.name == selected }
        options.forEach { choice ->
            ListItem(modifier = Modifier.editChoice { selected = choice.store.name },
                headlineContent = { Text(choice.label) },
                leadingContent = { RadioButton(choice == source, onClick = null) })
        }
        source?.let { ProviderOptions(ui, it, authorized) }
    }
    ui.navigate?.let { navigate ->
        LinkRow("Models & providers", "Manage saved keys and feature permissions") { navigate("catalog-provider") }
    }
}

@Composable
private fun ProviderOptions(ui: NoticeUi, source: SummarySource, authorized: Boolean) {
    val current = ui.local.summary
    val provider = when (source.endpoint.toHttpUrl().host) {
        "api.openai.com" -> "openai"
        "api.groq.com" -> "groq"
        else -> null
    }
    val choices = sharedModels.values.filter { it.provider == provider && "general" in it.tasks && "fast" in it.tasks }
    val matching = current?.takeIf(source::matches)
    var model by remember(current, source.endpoint, source.store.name) {
        mutableStateOf(matching?.model ?: choices.firstOrNull()?.model.orEmpty())
    }
    var language by remember(current) { mutableStateOf(current?.language.orEmpty()) }
    var instructions by remember(current) { mutableStateOf(current?.instructions.orEmpty()) }
    var words by remember(current) { mutableIntStateOf(current?.words ?: 65) }
    if (choices.isNotEmpty()) OptionsRow {
        choices.forEach { option ->
            FilterChip(model == option.model, { model = option.model }, { Text(option.model) })
        }
    }
    Field(model, "Chat completions model") { model = it.take(160) }
    Field(language, "Language (optional)") { language = it.take(60) }
    Field(instructions, "What to prioritize (optional)", lines = 3) { instructions = it.take(500) }
    Hint("One paragraph, followed by originals grouped by app. Very busy catch-ups summarize the newest eligible messages that fit.")
    ActionRow {
        for ((limit, label) in listOf(35 to "Brief", 65 to "Short", 110 to "Detailed"))
            FilterChip(limit == words, { words = limit }, { Text(label) })
    }
    val setup = SummarySetup(source.store.name, source.endpoint, model.trim(), language.trim(), instructions.trim(), words)
    if (setup != current || !authorized) ActionRow {
        Button(enabled = model.isNotBlank(), onClick = { ui.runtime.enableSummaries(source, setup) }) {
            Text(if (matching == null || !authorized) "Allow & enable summaries" else "Save summary settings")
        }
    }
}
