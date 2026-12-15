package com.doview.androidmods.remotesend

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.remotesend.PortableSnapshot
import com.doview.androidmods.core.remotesend.RoutePreference
import com.doview.androidmods.ui.Toggle

private val grantNames = mapOf(
    "clipboard" to "Copy to desktop clipboard",
    "file" to "Send files and save to folders",
    "paste" to "Paste into the active window",
    "preferences" to "Review shared preferences",
)

@Composable
private fun DeviceDetails(device: Device, edit: ((Device) -> Unit)? = null) {
    for (route in device.routes) {
        Text(if (route.relay) "Encrypted relay" else "Direct Tailnet", style = MaterialTheme.typography.labelLarge)
        Text(RemoteApi.endpoint(route.url).host)
    }
    HorizontalDivider(Modifier.padding(vertical = 8.dp))
    Text("Allowed on this phone", style = MaterialTheme.typography.titleSmall)
    for (grant in device.offered.sorted()) {
        val label = grantNames.getValue(grant)
        if (edit != null) Toggle(label, grant in device.approved) { on ->
            val next = device.copy(approved = if (on) device.approved + grant else device.approved - grant)
            edit(if (next.canSend(next.defaultAction)) next else next.copy(
                defaultAction = RemoteAction.entries.firstOrNull(next::canSend) ?: device.defaultAction))
        } else if (grant in device.approved) Text(label)
    }
}

@Composable
internal fun ReviewInvitation(
    pending: Device, previous: Device?, waiting: Boolean, error: String?, approve: (Device) -> Unit, close: () -> Unit,
) {
    var choice by remember(pending) { mutableStateOf(pending) }
    AlertDialog(onDismissRequest = { if (!waiting) close() },
        title = { Text(if (previous != null) "Link to ${previous.name}?" else "Trust this desktop?") },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Check the addresses on your desktop before approving.")
            DeviceDetails(choice, if (previous == null) ({ updated -> choice = updated }) else null)
            if (previous != null) Text("Your existing permissions stay the same.")
            error?.let { Text(it) }
        } },
        confirmButton = {
            Button(enabled = !waiting && choice.approved.isNotEmpty(), onClick = { approve(choice) }) { Text("Approve") }
        },
        dismissButton = { TextButton(enabled = !waiting, onClick = close) { Text("Cancel") } })
}

@Composable
internal fun DeviceDialog(
    device: Device, waiting: Boolean, enabled: Boolean, close: () -> Unit, save: (Device) -> Unit,
    remove: () -> Unit, test: () -> Unit, fetch: () -> Unit,
) {
    var choice by remember(device) { mutableStateOf(device) }
    var confirm by remember { mutableStateOf(false) }
    if (confirm) {
        AlertDialog(onDismissRequest = { confirm = false }, title = { Text("Revoke ${device.name}?") },
            text = { Text("Delete the pairing and its local queue. Android will ask each route to revoke access. Pair again to restore access.") },
            confirmButton = { TextButton(enabled = !waiting, onClick = remove) { Text("Revoke") } },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } })
        return
    }
    AlertDialog(onDismissRequest = close, title = { Text(device.name) }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            DeviceDetails(choice) { choice = if (it.canSend(RemoteAction.PASTE)) it else it.copy(followHome = false, phoneRdp = false) }
            if (device.hasRelay && device.hasDirect) {
                Text("Connection preference", style = MaterialTheme.typography.titleSmall)
                RoutePreference.entries.forEach {
                    Choice(it.label, choice.routePreference == it) { choice = choice.copy(routePreference = it) }
                }
            }
            if (enabled && device.hasRelay) {
                Text("Relay notifications", style = MaterialTheme.typography.titleSmall)
                Text("Affects the desktop receiver for all its relay senders.", style = MaterialTheme.typography.bodySmall)
                RelayMode.entries.forEach { Choice(it.label, choice.mode == it) { choice = choice.copy(mode = it) } }
            }
            val actions = RemoteAction.entries.filter(choice::canSend)
            if (actions.isNotEmpty()) Text("Default action", style = MaterialTheme.typography.titleSmall)
            actions.forEach { Choice(it.label, choice.defaultAction == it) { choice = choice.copy(defaultAction = it) } }
            HorizontalDivider()
            TextButton(onClick = test, enabled = enabled && !waiting && choice == device) { Text("Test connection") }
            if ("preferences" in device.approved) {
                TextButton(onClick = fetch, enabled = enabled && !waiting && choice == device) { Text("Review shared preferences") }
            }
            TextButton(onClick = { confirm = true }, enabled = !waiting) { Text("Revoke device") }
        }
    }, confirmButton = { TextButton(onClick = { save(choice) }, enabled = !waiting) { Text("Save") } },
        dismissButton = { TextButton(onClick = close) { Text("Close") } })
}

@Composable
internal fun Choice(label: String, selected: Boolean, choose: () -> Unit) {
    TextButton(onClick = choose) { Text(if (selected) "✓ $label" else label) }
}

@Composable
internal fun PreferenceDialog(device: Device, snapshot: PortableSnapshot, close: () -> Unit, apply: () -> Unit) {
    AlertDialog(onDismissRequest = close, title = { Text("Preferences from ${device.name}") },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            snapshot.settings.appearance?.let { Text("Appearance · $it") }
            snapshot.settings.favorites?.let { Text("Add compatible favorites · ${it.joinToString()}") }
            snapshot.settings.models?.forEach { (task, model) -> Text("$task · $model") }
            Text("Model suggestions stay inactive until you select them. Your keys, permissions and enabled mods stay on this device.")
        } },
        confirmButton = { TextButton(onClick = apply) { Text("Apply") } },
        dismissButton = { TextButton(onClick = close) { Text("Cancel") } })
}
