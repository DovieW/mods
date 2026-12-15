package com.doview.androidmods.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.saveProfile

internal data class SettingsDestination(val route: String, val label: String, val detail: String)

internal val settingsDestinations = listOf(
    SettingsDestination("catalog-provider", "Models & providers", "AI credentials, access and shared model suggestions"),
    SettingsDestination("backup", "Profiles & appearance", "Favorites, theme, portable settings and backup"),
)

@Composable
internal fun CatalogSettings(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var removing by remember { mutableStateOf<String?>(null) }
    Text("Appearance", style = MaterialTheme.typography.titleMedium)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (mode in listOf("system", "light", "dark")) {
            FilterChip(config.appearance == mode, { edit { it.copy(appearance = mode) } },
                { Text(mode.replaceFirstChar { it.titlecase() }) })
        }
    }
    HorizontalDivider(Modifier.padding(vertical = 12.dp))
    Text("Profiles", style = MaterialTheme.typography.titleMedium)
    Text("Save favorites, appearance and model suggestions together. Applying a profile keeps enabled mods, selected models and permissions unchanged.",
        style = MaterialTheme.typography.bodyMedium)
    for ((label, profile) in config.catalogProfiles) {
        ListItem(headlineContent = { Text(label) },
            supportingContent = { Text("${profile.favorites.size} favorites · ${profile.appearance}") },
            trailingContent = { Row {
                TextButton(onClick = { edit { profile.restore(it) } }) { Text("Apply") }
                TextButton(onClick = { removing = label }) { Text("Delete") }
            } })
    }
    if (config.catalogProfiles.size < 12) {
        OutlinedTextField(name, { name = it.take(40) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("New profile name") })
        TextButton(enabled = name.isNotBlank() && name.trim() !in config.catalogProfiles, onClick = {
            val label = name.trim()
            edit { it.saveProfile(label) }
            name = ""
        }) { Text("Save current preferences") }
    }
    removing?.let { label ->
        AlertDialog(onDismissRequest = { removing = null }, title = { Text("Delete $label?") },
            text = { Text("Your current preferences will stay as they are.") },
            confirmButton = { TextButton(onClick = {
                edit { it.copy(catalogProfiles = it.catalogProfiles - label) }
                removing = null
            }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("Cancel") } })
    }
    HorizontalDivider(Modifier.padding(vertical = 12.dp))
    Text("Portable settings", style = MaterialTheme.typography.titleMedium)
}
