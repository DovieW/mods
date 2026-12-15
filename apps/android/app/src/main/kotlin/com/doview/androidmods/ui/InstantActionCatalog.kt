package com.doview.androidmods.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import dev.patrickgold.florisboard.R

private val catalog = InstantAction.entries.groupBy(InstantAction::domain)

@Composable
internal fun InstantActionCatalog(
    settings: InstantActionsSettings,
    edit: ((InstantActionsSettings) -> InstantActionsSettings) -> Unit,
) {
    var detailId by rememberSaveable { mutableStateOf<String?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
        for ((group, actions) in catalog) {
            item("group-${group.id}", "group") {
                val available = actions.filter(InstantAction::hasDirectIntegration)
                val count = available.count { it.id !in settings.disabledActions }
                val state = when (count) {
                    0 -> ToggleableState.Off
                    available.size -> ToggleableState.On
                    else -> ToggleableState.Indeterminate
                }
                HorizontalDivider()
                ListItem(
                    modifier = Modifier.triStateToggleable(state, enabled = available.isNotEmpty(), role = Role.Checkbox) {
                        edit { it.setGroupEnabled(group, state != ToggleableState.On) }
                    },
                    headlineContent = { Text(group.title, style = MaterialTheme.typography.titleMedium) },
                    supportingContent = { Text(if (available.isEmpty()) "Needs a supported app integration" else "$count of ${available.size} enabled") },
                    trailingContent = { TriStateCheckbox(state, onClick = null, enabled = available.isNotEmpty()) },
                )
            }
            items(actions, key = { it.id }, contentType = { "action" }) { action ->
                ListItem(
                    modifier = Modifier.padding(start = 14.dp),
                    headlineContent = { Text(action.title) },
                    supportingContent = {
                        Text(when {
                            !action.hasDirectIntegration -> "Unavailable"
                            action.experimental -> "${action.summary} Experimental"
                            else -> action.summary
                        })
                    },
                    trailingContent = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(onClick = { detailId = action.id }) {
                                Icon(painterResource(R.drawable.mods_action_info),
                                    contentDescription = "Routing details for ${action.title}",
                                    modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Switch(action.hasDirectIntegration && action.id !in settings.disabledActions, onCheckedChange = { enabled ->
                                edit { it.setActionEnabled(action, enabled) }
                            }, enabled = action.hasDirectIntegration, modifier = Modifier.semantics { contentDescription = action.title })
                        }
                    },
                )
            }
        }
    }
    detailId?.let { id -> InstantAction.entries.firstOrNull { it.id == id } }?.let { action ->
        ActionDecisionDetails(action, settings, onSave = { value -> edit { it.setActionPreference(action, value) } },
            onClose = { detailId = null })
    }
}

@Composable
private fun ActionDecisionDetails(
    action: InstantAction,
    settings: InstantActionsSettings,
    onSave: (String) -> Unit,
    onClose: () -> Unit,
) {
    val saved = settings.actionPreferences[action.id].orEmpty()
    val limit = InstantActionsSettings.MAX_ACTION_PREFERENCE_LENGTH
    var preference by rememberSaveable(action.id, saved) { mutableStateOf(saved) }
    val changed = preference.trim() != saved
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(action.title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SelectionContainer {
                    DecisionDescription("Action choice", action.id, settings.actionChoiceDescription(action))
                }
                OutlinedTextField(preference, { preference = it.take(limit) }, Modifier.fillMaxWidth(),
                    label = { Text("Your preferences") },
                    placeholder = { Text("Add context or examples for when this action should run") },
                    supportingText = {
                        Text(when {
                            !action.hasDirectIntegration -> "Preferences are saved for when a supported integration is available."
                            settings.allows(action) -> "Saved preferences follow the built-in description."
                            else -> "Enable this action to apply its preferences."
                        })
                        if (preference.length >= limit) Text("$limit character limit reached")
                    },
                    minLines = 2, maxLines = 5,
                )
                HorizontalDivider()
                SelectionContainer {
                    DecisionDescription("Destination choice", action.domain.id, settings.destinationChoiceDescription(action.domain))
                }
            }
        },
        confirmButton = {
            TextButton(enabled = changed, onClick = { onSave(preference); onClose() }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(if (changed) "Cancel" else "Close") } },
    )
}

@Composable
private fun DecisionDescription(label: String, value: String, description: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.titleSmall)
        Text(value, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(description, style = MaterialTheme.typography.bodyMedium)
    }
}
