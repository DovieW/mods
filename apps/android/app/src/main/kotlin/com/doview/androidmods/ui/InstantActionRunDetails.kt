package com.doview.androidmods.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.doview.androidmods.history.DictationRunEntry
import com.doview.androidmods.history.ActionSpeechSnapshot
import com.doview.androidmods.history.ActionCitation
import com.doview.androidmods.history.DictationRunStep
import com.doview.androidmods.history.ACTION_PHRASE
import com.doview.androidmods.history.FINAL_SPEECH
import com.doview.androidmods.history.TRANSCRIPTION
import com.doview.androidmods.history.savedOpeningSpeech
import com.doview.androidmods.mods
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun InstantActionRunDetails(run: DictationRunEntry, onClose: () -> Unit, onDelete: () -> Unit) {
    val store = LocalContext.current.mods.history
    val date = remember(run.startedAt) { DateFormat.getDateTimeInstance().format(Date(run.startedAt)) }
    val steps = remember(run.timeline) { runCatching { run.steps() }.getOrDefault(emptyList()) }
    val addressed = steps.any { it.name == ACTION_PHRASE }
    val summary = remember(steps) { buildActionRunSummary(steps) }
    val format = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 } }
    val transcript by produceState<String?>(null, store, run.entryId) {
        value = run.entryId?.let { runCatching { store.transcript(it)?.text }.getOrNull() }
    }
    var showAll by rememberSaveable(run.id) { mutableStateOf(false) }
    var replay by rememberSaveable(run.id) { mutableStateOf(false) }
    val total = "${format.format(run.elapsedMs / 1_000.0)} s"
    val finalText = summary.finalText ?: transcript
    val canReplay = !finalText.isNullOrBlank() && steps.any {
        it.name in setOf("Action failed", "Launch failed") || it.call?.failed == true
    }

    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(!showAll, onClick = { showAll = false }, label = { Text("Summary") })
            FilterChip(showAll, onClick = { showAll = true }, label = { Text("Show all (${steps.size})") })
        }
        androidx.compose.runtime.key(showAll) {
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item("summary", "header") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(run.outcome, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
                        Text(listOfNotNull(total, date, run.appPackage).joinToString(" · "), style = MaterialTheme.typography.bodySmall)
                        if (canReplay) TextButton(onClick = { replay = true }) { Text("Evaluate this run") }
                        if (!showAll && summary.transcriptions.isNotEmpty()) {
                            val decisionCount = summary.decisions.count { it.call != null && it.name.endsWith("decision") }
                            val handoffs = summary.decisions.count { it.call != null && it.name in setOf("LLM handoff", "Web search") }
                            Text("Calls · ${summary.transcriptions.size} transcription · $decisionCount routing · $handoffs handoff",
                                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
                if (showAll) {
                    item("timeline", "header") {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("Full timeline", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                            Text("0 s → $total", style = MaterialTheme.typography.labelMedium)
                        }
                    }
                    itemsIndexed(summary.timeline, key = { index, _ -> "event-$index" }, contentType = { _, step ->
                        if (step.call == null) "event" else "call"
                    }) { _, event ->
                        if (event.call != null) ActionCallCard(event, run.elapsedMs)
                        else TimelineEvent(event, "+${format.format(event.atMs / 1_000.0)} s")
                    }
                    if (summary.finalText == null && transcript != null) {
                        item("saved-transcript", "speech") {
                            Text("Saved transcript", style = MaterialTheme.typography.titleSmall)
                            SpeechText(transcript, "")
                        }
                    }
                } else {
                    item("heard", "speech") {
                        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text("What it heard", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                                if (addressed) Text("Activation phrase recognized", style = MaterialTheme.typography.labelLarge)
                                else Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text("Opening speech", style = MaterialTheme.typography.labelLarge)
                                    summary.opening?.source?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                                    SpeechText(summary.opening?.text, "No opening text was saved.", maxLines = 4)
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text("Full transcript", style = MaterialTheme.typography.labelLarge)
                                    SpeechText(finalText, "No full transcript was saved.", maxLines = 4)
                                }
                            }
                        }
                    }
                    item("decisions", "header") {
                        Text("What it decided", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                        if (summary.decisions.isEmpty()) Text("No routing decision was saved.", style = MaterialTheme.typography.bodySmall)
                    }
                    itemsIndexed(summary.decisions, key = { index, _ -> "decision-$index" },
                        contentType = { _, _ -> "decision" }) { _, step ->
                        val call = step.call
                        if (call != null) SummaryCall(step, "${call.stage} · ${step.name}", call.output)
                        else TimelineEvent(step)
                    }
                    if (summary.transcriptions.isNotEmpty()) {
                        item("transcriptions", "header") {
                            Text("Transcription attempts (${summary.transcriptions.size})", Modifier.semantics { heading() },
                                style = MaterialTheme.typography.titleMedium)
                        }
                        itemsIndexed(summary.transcriptions, key = { index, _ -> "transcription-$index" },
                            contentType = { _, _ -> "attempt" }) { _, step ->
                            val call = checkNotNull(step.call)
                            val text = call.output?.takeIf { it != finalText && it != summary.opening?.text }
                            SummaryCall(step, call.stage, text)
                        }
                    }
                }
                item("actions", "actions") {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        TextButton(onClick = onDelete) { Text("Delete details") }
                        TextButton(onClick = onClose) { Text("Close") }
                    }
                }
            }
        }
    }
    if (replay && finalText != null) {
        val reply = steps.lastOrNull { it.name == "Clarification reply used" }?.speech?.text
        InstantActionReplayDialog(run, finalText, summary.opening?.text, reply, addressed) { replay = false }
    }
}

internal data class ActionRunSummary(
    val opening: ActionSpeechSnapshot?,
    val finalText: String?,
    val transcriptions: List<DictationRunStep>,
    val decisions: List<DictationRunStep>,
    val timeline: List<DictationRunStep>,
)

internal fun buildActionRunSummary(steps: List<DictationRunStep>): ActionRunSummary {
    val timeline = steps.sortedBy { it.atMs }
    val transcriptions = timeline.filter { it.name == TRANSCRIPTION && it.call != null }
    val opening = timeline.savedOpeningSpeech()
    val decisionCalls = timeline.filter { it.call != null && it.name != TRANSCRIPTION }
    val summaryEvents = setOf("Opening decision reused", "Route selected", "Exact device command",
        "Asked for clarification", "Clarification reply used", "Action dispatched", "Action failed", "Literal dictation requested")
    val decisions = timeline.filter { step ->
        step.call != null && step.name != TRANSCRIPTION || step.name in summaryEvents ||
            decisionCalls.isEmpty() && step.name in setOf("Opening decision ready", "Destination decision", "Action decision")
    }
    return ActionRunSummary(opening, timeline.lastOrNull { it.name == FINAL_SPEECH }?.speech?.text,
        transcriptions, decisions, timeline)
}

@Composable
private fun SpeechText(value: String?, empty: String, maxLines: Int = Int.MAX_VALUE) {
    if (value == null) Text(empty, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    else SelectionContainer { Text(value, style = MaterialTheme.typography.bodyMedium, maxLines = maxLines, overflow = TextOverflow.Ellipsis) }
}

@Composable
private fun TimelineEvent(step: DictationRunStep, start: String? = null) {
    Column(Modifier.padding(horizontal = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(listOfNotNull(start, step.name).joinToString(" · "), style = MaterialTheme.typography.labelLarge)
        step.speech?.let {
            Text(it.source, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
            SpeechText(it.text, "")
        }
        step.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun SummaryCall(step: DictationRunStep, title: String, text: String?) {
    val call = step.call ?: return
    val color = if (call.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary
    Column(Modifier.fillMaxWidth().padding(horizontal = 6.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(title, style = MaterialTheme.typography.labelLarge)
        Text(listOfNotNull(call.result?.replace('_', ' ') ?: "Interrupted", call.durationMs?.let { "$it ms" }).joinToString(" · "),
            color = color, style = MaterialTheme.typography.bodyMedium)
        if (call.model.isNotBlank()) Text(call.model, style = MaterialTheme.typography.labelSmall)
        call.interpretedQuestion?.let { question ->
            Text("Interpreted question", style = MaterialTheme.typography.labelLarge)
            SpeechText(question, "")
            if (text != null) Text("Answer", style = MaterialTheme.typography.labelLarge)
        }
        text?.let { SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 3,
            overflow = TextOverflow.Ellipsis) } }
        CitationLinks(call.citations)
    }
}

@Composable
private fun ActionCallCard(step: DictationRunStep, totalMs: Long) {
    val call = step.call ?: return
    var expanded by rememberSaveable { mutableStateOf(false) }
    var showRequest by rememberSaveable { mutableStateOf(false) }
    val scheme = MaterialTheme.colorScheme
    val color = when {
        call.failed -> scheme.error
        step.name == "LLM handoff" -> scheme.tertiary
        else -> scheme.primary
    }
    val duration = call.durationMs
    Card(onClick = { expanded = !expanded }, colors = CardDefaults.cardColors(containerColor = scheme.surfaceContainerLow)) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(step.name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                Text(duration?.let { "$it ms" } ?: "Interrupted", color = color, style = MaterialTheme.typography.labelLarge)
            }
            Text("${call.stage} · ${call.result ?: "No result recorded"}", style = MaterialTheme.typography.bodySmall)
            Text("+${step.atMs} ms · ${call.model}", style = MaterialTheme.typography.labelSmall)
            val baseline = scheme.surfaceContainerHighest
            Box(Modifier.fillMaxWidth().height(9.dp).drawBehind {
                val total = totalMs.coerceAtLeast(1L).toFloat()
                val minimum = 3.dp.toPx().coerceAtMost(size.width)
                val start = (size.width * step.atMs / total).coerceIn(0f, (size.width - minimum).coerceAtLeast(0f))
                val span = (size.width * (duration ?: 0) / total).coerceIn(minimum, size.width - start)
                val radius = CornerRadius(size.height / 2)
                drawRoundRect(baseline, cornerRadius = radius)
                drawRoundRect(color, topLeft = Offset(start, 0f), size = Size(span, size.height), cornerRadius = radius)
            })
            if (expanded) {
                Text("${call.provider} · ${call.model}", style = MaterialTheme.typography.bodyMedium)
                call.audioMs?.let { Text("Audio · $it ms", style = MaterialTheme.typography.bodySmall) }
                if (call.screenContext) Text("Window screenshot attached", style = MaterialTheme.typography.bodySmall)
                if (call.requestBody != null) TextButton(onClick = { showRequest = true }) { Text("Request JSON") }
                call.input?.let {
                    Text("Text sent for this decision", style = MaterialTheme.typography.labelLarge)
                    SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
                call.requestedTier?.let { Text("Requested tier · $it", style = MaterialTheme.typography.bodySmall) }
                call.servedTier?.let { Text("Served tier · $it", style = MaterialTheme.typography.bodySmall) }
                if (call.inputTokens != null || call.outputTokens != null) {
                    Text("Tokens · ${call.inputTokens ?: "—"} in · ${call.outputTokens ?: "—"} out",
                        style = MaterialTheme.typography.bodySmall)
                }
                call.interpretedQuestion?.let { question ->
                    Text("Interpreted question", style = MaterialTheme.typography.labelLarge)
                    SpeechText(question, "")
                }
                call.output?.let { output ->
                    val label = when {
                        step.name == TRANSCRIPTION -> "Returned transcript"
                        call.interpretedQuestion != null -> "Answer"
                        else -> "Returned details"
                    }
                    Text(label, style = MaterialTheme.typography.labelLarge)
                    SelectionContainer { Text(output, style = MaterialTheme.typography.bodySmall) }
                }
                CitationLinks(call.citations)
            }
        }
    }
    if (showRequest && call.requestBody != null) {
        ActionRequestDialog(call.requestBody, "Recorded request body · ${call.provider}" +
            if (call.screenContext) "\nThe window image is omitted." else "") { showRequest = false }
    }
}

@Composable
private fun CitationLinks(citations: List<ActionCitation>) {
    val browser = LocalUriHandler.current
    for (citation in citations) {
        TextButton(onClick = { runCatching { browser.openUri(citation.url) } }) {
            Text(citation.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}
