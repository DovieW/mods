package com.doview.androidmods.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private enum class ClipFilter(val title: String) {
    ALL("All"), DIFFERENCES("Differences"), MORE_EDITS("More edits"), FAILED("Failed"), EXACT("Exact");

    fun matches(clip: EvalClip): Boolean = when (this) {
        ALL -> true
        DIFFERENCES -> (clip.batch.edits ?: 0) > 0 || (clip.candidate.edits ?: 0) > 0
        MORE_EDITS -> clip.batch.edits != null && clip.candidate.edits != null && clip.candidate.edits > clip.batch.edits
        FAILED -> clip.failed
        EXACT -> clip.batch.edits == 0 && clip.candidate.edits == 0
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DictationEvalClips(report: DictationEval, onClose: () -> Unit) {
    val context = LocalContext.current
    val result by produceState<Result<List<EvalClip>>?>(null, report.id) {
        value = withContext(Dispatchers.IO) { runCatching { loadEvalClips(context, report) } }
    }
    var selected by remember(report.id) { mutableStateOf<EvalClip?>(null) }
    var filter by remember(report.id) { mutableStateOf(ClipFilter.ALL) }
    val clips = result?.getOrNull()
    val clip = selected
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        if (clip != null) {
            ClipDetails(clip, report, onBack = { selected = null })
        } else {
            Text("Clips", Modifier.padding(horizontal = 20.dp).semantics { heading() },
                style = MaterialTheme.typography.titleLarge)
            when {
                result == null -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(20.dp))
                result?.isFailure == true -> Text("Could not open the saved clip results.", Modifier.padding(20.dp))
                clips.isNullOrEmpty() -> Text("This run saved summary results only.", Modifier.padding(20.dp))
                else -> ClipList(clips, report, filter, { filter = it }, { selected = it })
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ClipList(
    clips: List<EvalClip>,
    report: DictationEval,
    filter: ClipFilter,
    onFilter: (ClipFilter) -> Unit,
    onSelect: (EvalClip) -> Unit,
) {
    val counts = remember(clips) { ClipFilter.entries.associateWith { type -> clips.count(type::matches) } }
    val visible = remember(clips, filter) { clips.filter(filter::matches) }
    val seconds = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 } }
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ClipFilter.entries.forEach { type ->
            FilterChip(selected = filter == type, onClick = { onFilter(type) },
                label = { Text("${type.title} ${counts.getValue(type)}") })
        }
    }
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 560.dp)) {
        if (visible.isEmpty()) item(key = "empty", contentType = "status") {
            Text("No clips match this filter.", Modifier.padding(20.dp))
        }
        items(visible, key = { it.number }, contentType = { "clip" }) { clip ->
            ListItem(
                modifier = Modifier.clickable { onSelect(clip) },
                headlineContent = { Text("Clip ${clip.number}") },
                supportingContent = {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        val quality = if (clip.failure == "decode") "Audio unreadable"
                        else "${report.batch.displayName} ${editSummary(clip.batch)} · ${report.candidate.displayName} ${editSummary(clip.candidate)}"
                        val duration = clip.audioMs.takeIf { it > 0 }?.let { "${seconds.format(it / 1_000.0)} s" }
                        Text(listOfNotNull(duration, quality).joinToString(" · "))
                        Text(clip.reference, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                },
            )
        }
    }
}

private fun editSummary(attempt: EvalClipAttempt): String = when (attempt.edits) {
    null -> "failed"
    1 -> "1 edit"
    else -> "${attempt.edits} edits"
}

@Composable
private fun ClipDetails(clip: EvalClip, report: DictationEval, onBack: () -> Unit) {
    val diffs by produceState<Pair<List<EvalWordChange>, List<EvalWordChange>>?>(null, report.id, clip.number) {
        value = withContext(Dispatchers.Default) {
            val batch = clip.batch.text?.let { evalWordChanges(clip.reference, it) }.orEmpty()
            val candidate = clip.candidate.text?.let { evalWordChanges(clip.reference, it) }.orEmpty()
            batch to candidate
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 20.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(onClick = onBack) { Text("Clips") }
        Text("Clip ${clip.number}", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
    }
    SelectionContainer {
        LazyColumn(
            Modifier.fillMaxWidth().heightIn(max = 650.dp).padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item(key = "reference") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Saved transcript", style = MaterialTheme.typography.titleMedium)
                    Text(clip.reference)
                    if (clip.failure == "decode") Text("The saved audio could not be read.")
                }
            }
            if (clip.failure == null) {
                item(key = "batch") {
                    ClipAttemptDetails(report.batch.displayName, clip.batch, diffs?.first)
                }
                item(key = "candidate") {
                    ClipAttemptDetails(report.candidate.displayName, clip.candidate, diffs?.second)
                }
            }
        }
    }
}

@Composable
private fun ClipAttemptDetails(name: String, attempt: EvalClipAttempt, changes: List<EvalWordChange>?) {
    val seconds = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 } }
    val wait = attempt.waitMs?.let { "${seconds.format(it / 1_000.0)} s wait" }
    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        HorizontalDivider()
        Text(name, style = MaterialTheme.typography.titleMedium)
        Text(listOfNotNull(editSummary(attempt), wait).joinToString(" · "), style = MaterialTheme.typography.labelMedium)
        if (attempt.failure != null) {
            Text(failureLabel(attempt.failure))
            return@Column
        }
        Text(attempt.text?.ifBlank { "Empty transcript" } ?: "Transcript unavailable")
        if (!changes.isNullOrEmpty()) {
            Text("Word changes", style = MaterialTheme.typography.titleSmall)
            changes.forEach { change ->
                val line = when {
                    change.reference == null -> "Added “${change.output}”"
                    change.output == null -> "Dropped “${change.reference}”"
                    else -> "“${change.reference}” → “${change.output}”"
                }
                Text(line, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

private fun failureLabel(reason: String): String = when {
    reason.startsWith("http_") -> "Request failed with HTTP ${reason.removePrefix("http_")}"
    reason == "timeout" -> "The request timed out."
    reason == "network" -> "Could not reach the transcription provider."
    else -> "Transcription failed."
}
