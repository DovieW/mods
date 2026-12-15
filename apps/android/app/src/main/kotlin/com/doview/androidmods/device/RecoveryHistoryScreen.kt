package com.doview.androidmods.device

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.mods.recovery.RecoveryEntry
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
internal fun RecoveryHistoryScreen() {
    val history = LocalContext.current.mods.recoveryHistory
    var refresh by remember { mutableIntStateOf(0) }
    val entries by produceState<List<RecoveryEntry>?>(null, refresh) { value = history.entries() }
    val time = remember { DateTimeFormatter.ofPattern("MMM d, h:mm:ss a").withZone(ZoneId.systemDefault()) }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Text("Recent health changes, recovery attempts, and reminders on this phone.")
            TextButton(onClick = { refresh++ }) { Text("Refresh") }
        }
        val current = entries
        when {
            current == null -> item { CircularProgressIndicator() }
            current.isEmpty() -> item { Text("No recovery events recorded yet.") }
            else -> items(current) { entry ->
                ElevatedCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(entry.service.title, style = MaterialTheme.typography.titleMedium)
                        Text(entry.event.title)
                        Text("${time.format(Instant.ofEpochMilli(entry.at))} · ${entry.trigger.title}",
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}
