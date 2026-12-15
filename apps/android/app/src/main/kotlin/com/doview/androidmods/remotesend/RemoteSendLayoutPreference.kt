package com.doview.androidmods.remotesend

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.RemoteSendButton
import com.doview.androidmods.core.RemoteSendLayout
import com.doview.androidmods.core.RemoteSendPresentation
import com.doview.androidmods.ui.LinkRow

@Composable
internal fun RemoteSendLayoutPreference(value: RemoteSendPresentation, save: (RemoteSendPresentation) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    LinkRow("Layout and button order", if (value.layout == RemoteSendLayout.DOCK) "Dock" else "Bottom sheet") { open = true }
    if (!open) return
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("Layout and button order") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(value.layout == RemoteSendLayout.DOCK,
                        { save(value.copy(layout = RemoteSendLayout.DOCK)) }, { Text("Dock") })
                    FilterChip(value.layout == RemoteSendLayout.SHEET,
                        { save(value.copy(layout = RemoteSendLayout.SHEET)) }, { Text("Bottom sheet") })
                }
                for (input in listOf(true, false)) {
                    val buttons = value.buttons(input)
                    Text(if (input) "From this phone" else "On the computer", style = MaterialTheme.typography.titleSmall)
                    buttons.forEachIndexed { index, button ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(button.label, Modifier.weight(1f))
                            MoveButton(button, up = true, enabled = index > 0) {
                                val changed = buttons.toMutableList().apply { add(index - 1, removeAt(index)) }
                                save(value.copy(order = if (input) changed + value.buttons(false) else value.buttons(true) + changed))
                            }
                            MoveButton(button, up = false, enabled = index < buttons.lastIndex) {
                                val changed = buttons.toMutableList().apply { add(index + 1, removeAt(index)) }
                                save(value.copy(order = if (input) changed + value.buttons(false) else value.buttons(true) + changed))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text("Done") } },
    )
}

@Composable
private fun MoveButton(button: RemoteSendButton, up: Boolean, enabled: Boolean, move: () -> Unit) {
    val direction = if (up) "up" else "down"
    TextButton(onClick = move, enabled = enabled,
        modifier = Modifier.semantics { contentDescription = "Move ${button.label} $direction" }) {
        Text(if (up) "↑" else "↓")
    }
}
