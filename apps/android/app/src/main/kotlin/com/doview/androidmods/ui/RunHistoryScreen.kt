package com.doview.androidmods.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.material3.FilterChip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.paging.LoadState
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import androidx.paging.map
import com.doview.androidmods.history.DictationRunEntry
import com.doview.androidmods.history.actionHistoryLabel
import com.doview.androidmods.mods
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

private data class RunHistoryRow(val run: DictationRunEntry, val actionLabel: String?)

@Composable
internal fun RunHistoryScreen(actionsOnly: Boolean = false) {
    val context = LocalContext.current
    val store = context.mods.history
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf<DictationRunEntry?>(null) }
    var deleting by remember { mutableStateOf<DictationRunEntry?>(null) }
    var failuresOnly by rememberSaveable { mutableStateOf(false) }
    val runs = remember(store, actionsOnly, failuresOnly) {
        store.runs(actionsOnly, failuresOnly).map { page ->
            page.map { run ->
                val label = if (actionsOnly) withContext(Dispatchers.Default) { run.actionHistoryLabel() } else null
                RunHistoryRow(run, label)
            }
        }
    }.collectAsLazyPagingItems()
    val date = remember { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT) }

    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        if (!actionsOnly) item("paste-filter") {
            FilterChip(selected = failuresOnly, onClick = { failuresOnly = !failuresOnly }, label = { Text("Delivery failures") })
        }
        when {
            runs.loadState.refresh is LoadState.Error -> item {
                LinkRow("Could not load runs", "Tap to retry", runs::retry)
            }
            runs.loadState.refresh is LoadState.Loading && runs.itemCount == 0 -> item {
                LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            runs.itemCount == 0 -> item {
                Text(if (failuresOnly && !actionsOnly) "No recorded paste or Auto Send failures." else if (actionsOnly) "Runs with saved opening speech appear here while Dictation history is enabled."
                else "New runs appear here while Dictation history is enabled.", Modifier.padding(vertical = 12.dp))
            }
        }
        items(runs.itemCount, key = runs.itemKey { it.run.id }, contentType = { "run" }) { index ->
            val row = runs[index] ?: return@items
            val run = row.run
            ListItem(
                modifier = Modifier.clickable { selected = run },
                headlineContent = { Text(run.outcome) },
                supportingContent = {
                    Text(listOfNotNull(date.format(Date(run.startedAt)), run.appPackage).joinToString(" · "))
                },
                trailingContent = row.actionLabel?.let { label -> { ActionHistoryChip(label) } },
            )
        }
    }
    selected?.let { run ->
        val delete: () -> Unit = {
            selected = null
            deleting = run
        }
        if (actionsOnly) InstantActionRunDetails(run, onClose = { selected = null }, onDelete = delete)
        else DictationRunDialog(run, onClose = { selected = null }, onDelete = delete)
    }
    deleting?.let { run ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete these run details?") },
            confirmButton = { TextButton(onClick = {
                deleting = null
                scope.launch {
                    if (runCatching { store.deleteRun(run.id) }.isFailure) context.notice("Delete failed")
                }
            }) { Text("Delete details") } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun ActionHistoryChip(label: String) {
    val scheme = MaterialTheme.colorScheme
    Surface(shape = CircleShape, color = scheme.secondaryContainer, contentColor = scheme.onSecondaryContainer) {
        Text(label, Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
internal fun DictationRunDialog(run: DictationRunEntry, onClose: () -> Unit, onDelete: (() -> Unit)? = null) {
    val store = LocalContext.current.mods.history
    val date = remember { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.MEDIUM) }
    val seconds = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 3 } }
    val steps = remember(run) { runCatching { run.steps() }.getOrDefault(emptyList()) }
    var request by remember(run.id) { mutableStateOf<Pair<JsonObject, String>?>(null) }
    val transcript by produceState<String?>(null, run.entryId) {
        value = run.entryId?.let { runCatching { store.transcript(it)?.text }.getOrNull() }
    }
    val screenshot by produceState<android.graphics.Bitmap?>(null, store, run.id) {
        if (run.pasteFailed) value = withContext(Dispatchers.IO) {
            store.pasteScreenshot(run.id)?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        }
    }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Run details") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                RunDiagnosticsActions(run, hasScreenshot = screenshot != null)
                HorizontalDivider()
                SelectionContainer {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        item {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(run.outcome, style = MaterialTheme.typography.titleMedium)
                                Text(date.format(Date(run.startedAt)))
                                Text("${seconds.format(run.elapsedMs / 1_000.0)} s total")
                                run.appPackage?.let { Text(it) }
                            }
                        }
                        screenshot?.let { bitmap ->
                            item { Text("At delivery failure", style = MaterialTheme.typography.titleSmall)
                                Image(bitmap.asImageBitmap(), "Destination window at delivery failure", Modifier.fillMaxWidth()) }
                        }
                        item { HorizontalDivider() }
                        items(steps) { step ->
                            Column {
                                Text("+${seconds.format(step.atMs / 1_000.0)} s · ${step.name}",
                                    style = MaterialTheme.typography.labelLarge)
                                (step.detail ?: step.call?.result)?.takeIf(String::isNotBlank)?.let { Text(it) }
                                step.call?.requestBody?.let { body ->
                                    TextButton(onClick = { request = body to step.call.provider }) { Text("Request JSON") }
                                }
                            }
                        }
                        transcript?.let { value ->
                            item {
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    HorizontalDivider()
                                    Text("Transcript", style = MaterialTheme.typography.titleSmall)
                                    Text(value)
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Close") } },
        dismissButton = onDelete?.let { delete -> { TextButton(onClick = delete) { Text("Delete details") } } },
    )
    request?.let { (body, provider) ->
        ActionRequestDialog(body, "Recorded request body · $provider") { request = null }
    }
}
