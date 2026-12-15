package com.doview.androidmods.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.dictation.DockImageSource
import com.doview.androidmods.mods
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun ImageSourceSettings(settings: DictationSettings, edit: DictationEditor) {
    val context = LocalContext.current
    val store = context.mods.imageFolders
    val folders by store.sources.collectAsState()
    val sources = DockImageSource.builtIns + folders
    val options = listOf("continue" to "Continue last source") + sources.map { it.id to it.label }
    val selected = options.firstOrNull { it.first == settings.imageButtonSource } ?: options.first()
    var choosing by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) scope.launch {
            try {
                store.add(uri)
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                context.notice("Could not save access to this image folder")
            }
        }
    }
    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        item { LinkRow("Main button", selected.second) { choosing = true } }
        item {
            Text("Continue starts each recording with combined recent images, newest first. After a paste it follows that source. Choose Screenshots to always start there.",
                Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodyMedium)
        }
        item { Text("Show on long press", Modifier.padding(16.dp), style = MaterialTheme.typography.titleMedium) }
        items(sources, key = { it.id }) { source ->
            Toggle(source.label, source.id !in settings.hiddenImageSources) { show ->
                edit { it.copy(hiddenImageSources = if (show) it.hiddenImageSources - source.id else it.hiddenImageSources + source.id) }
            }
            val tree = source.tree
            if (tree != null) TextButton(onClick = {
                scope.launch {
                    try {
                        store.remove(tree)
                        edit { it.copy(imageButtonSource = if (it.imageButtonSource == source.id) "continue" else it.imageButtonSource,
                            hiddenImageSources = it.hiddenImageSources - source.id) }
                    } catch (failure: Exception) {
                        if (failure is CancellationException) throw failure
                        context.notice("Could not remove the folder")
                    }
                }
            }) { Text("Remove folder") }
        }
        item { TextButton(onClick = { picker.launch(null) }) { Text("Add image folder") } }
    }
    if (choosing) AlertDialog(
        onDismissRequest = { choosing = false }, title = { Text("Main button") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()).selectableGroup()) {
                for ((id, label) in options) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected.first == id, role = Role.RadioButton) {
                        edit { it.copy(imageButtonSource = id) }
                        choosing = false
                    }, verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected.first == id, onClick = null)
                        Text(label, Modifier.padding(start = 12.dp))
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { choosing = false }) { Text("Close") } },
    )
}
