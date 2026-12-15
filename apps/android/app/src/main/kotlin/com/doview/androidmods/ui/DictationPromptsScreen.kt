package com.doview.androidmods.ui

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
import com.doview.androidmods.core.CleanupMode
import com.doview.androidmods.core.DictationPrompt
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.PromptAssignment
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun DictationPromptsScreen(settings: DictationSettings, edit: DictationEditor) {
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
    var editing by remember { mutableStateOf<DictationPrompt?>(null) }
    var deleting by remember { mutableStateOf<DictationPrompt?>(null) }
    var choosingApp by rememberSaveable { mutableStateOf(false) }
    var selectedApp by remember { mutableStateOf<Pair<String, String>?>(null) }
    LazyColumn(contentPadding = PaddingValues(16.dp)) {
        item {
            Text("Prompts edit regular dictation in assigned apps using your action details model.")
            TextButton(onClick = { editing = DictationPrompt(UUID.randomUUID().toString(), "", "") }) { Text("New prompt") }
        }
        items(settings.prompts, key = { "prompt/" + it.id }) { prompt ->
            LinkRow(prompt.name, prompt.instructions) { editing = prompt }
        }
        item {
            HorizontalDivider(Modifier.padding(vertical = 12.dp))
            Text("App assignments", style = MaterialTheme.typography.titleMedium)
            TextButton(enabled = settings.prompts.isNotEmpty(), onClick = { choosingApp = true }) { Text("Assign an app") }
        }
        items(settings.promptAssignments.keys.sorted(), key = { "app/" + it }) { pkg ->
            val label = apps.find { it.first == pkg }?.second ?: pkg
            val choice = settings.cleanupFor(pkg)
            LinkRow(label, choice?.let { "${it.first.name} · ${it.second.label}" }) { selectedApp = pkg to label }
        }
    }
    editing?.let { prompt ->
        key(prompt.id) {
            var name by rememberSaveable { mutableStateOf(prompt.name) }
            var instructions by rememberSaveable { mutableStateOf(prompt.instructions) }
            AlertDialog(onDismissRequest = { editing = null }, title = { Text("Cleanup prompt") }, text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(name, { name = it.take(80) }, label = { Text("Name") }, singleLine = true)
                    OutlinedTextField(instructions, { instructions = it.take(4_000) }, label = { Text("Instructions") },
                        minLines = 3, maxLines = 6)
                }
            }, confirmButton = {
                TextButton(enabled = name.isNotBlank() && instructions.isNotBlank(), onClick = {
                    val saved = prompt.copy(name = name.trim(), instructions = instructions.trim())
                    edit { current ->
                        current.copy(prompts = if (current.prompts.any { it.id == saved.id }) {
                            current.prompts.map { if (it.id == saved.id) saved else it }
                        } else current.prompts + saved)
                    }
                    editing = null
                }) { Text("Save") }
            }, dismissButton = {
                if (settings.prompts.any { it.id == prompt.id }) TextButton(onClick = {
                    editing = null
                    deleting = prompt
                }) { Text("Delete") }
            })
        }
    }
    deleting?.let { prompt ->
        AlertDialog(onDismissRequest = { deleting = null }, title = { Text("Delete ${prompt.name}?") },
            text = { Text("Apps assigned to this prompt will return to regular dictation.") },
            confirmButton = { TextButton(onClick = {
                edit { it.removePrompt(prompt.id) }
                deleting = null
            }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } })
    }
    if (choosingApp) {
        var query by rememberSaveable { mutableStateOf("") }
        AlertDialog(onDismissRequest = { choosingApp = false }, title = { Text("Assign an app") }, text = {
            Column {
                OutlinedTextField(query, { query = it }, label = { Text("Find an app") }, singleLine = true)
                LazyColumn(Modifier.heightIn(max = 360.dp)) {
                    items(apps.filter { (id, name) -> id.contains(query, true) || name.contains(query, true) },
                        key = { it.first }) { app ->
                        LinkRow(app.second) { choosingApp = false; selectedApp = app }
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { choosingApp = false }) { Text("Cancel") } })
    }
    selectedApp?.let { (pkg, label) ->
        val assignment = settings.promptAssignments[pkg]
        var promptId by rememberSaveable(pkg) { mutableStateOf(assignment?.promptId ?: settings.prompts.firstOrNull()?.id) }
        var mode by rememberSaveable(pkg) { mutableStateOf(assignment?.mode ?: CleanupMode.PREVIEW) }
        AlertDialog(onDismissRequest = { selectedApp = null }, title = { Text(label) }, text = {
            LazyColumn(Modifier.heightIn(max = 380.dp)) {
                items(settings.prompts, key = { it.id }) { prompt ->
                    LinkRow(if (prompt.id == promptId) "✓ ${prompt.name}" else prompt.name) { promptId = prompt.id }
                }
                item { HorizontalDivider() }
                items(CleanupMode.entries) { option ->
                    LinkRow(if (mode == option) "✓ ${option.label}" else option.label) { mode = option }
                }
            }
        }, confirmButton = {
            TextButton(enabled = settings.prompts.any { it.id == promptId }, onClick = {
                val id = promptId ?: return@TextButton
                edit { config -> config.copy(promptAssignments = config.promptAssignments + (pkg to PromptAssignment(id, mode))) }
                selectedApp = null
            }) { Text("Save") }
        }, dismissButton = {
            if (assignment != null) TextButton(onClick = {
                edit { it.copy(promptAssignments = it.promptAssignments - pkg) }
                selectedApp = null
            }) { Text("Remove assignment") }
        })
    }
}
