package com.doview.androidmods.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.doview.androidmods.actions.ActionEvalArchive
import com.doview.androidmods.actions.ActionEvalCase
import com.doview.androidmods.actions.ActionEvalRecord
import com.doview.androidmods.actions.ActionEvalResult
import com.doview.androidmods.actions.actionEvalJson
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

internal enum class ActionEvalOutcome(val label: String) {
    PASSED("Passed"), FAILED("Failed"), ERROR("Error"),
}

internal data class ActionEvalReviewCase(
    val id: String,
    val title: String,
    val category: String?,
    val spoken: String?,
    val reply: String?,
    val expected: JsonObject?,
    val actual: JsonObject?,
    val outcome: ActionEvalOutcome?,
    val failures: List<String> = emptyList(),
    val requests: Int? = null,
    val openingText: String? = null,
)

internal data class ActionEvalReviewRun(
    val id: String,
    val title: String,
    val subtitle: String,
    val date: Instant?,
    val model: String?,
    val cases: List<ActionEvalReviewCase>,
    val requests: Int,
    val selected: Int? = null,
    val status: String? = null,
    val legacy: Boolean = false,
    val resolverSetup: String? = null,
    val imageContext: Boolean = false,
) {
    val summary = "${cases.count { it.outcome == ActionEvalOutcome.PASSED }} passed · " +
        "${cases.count { it.outcome == ActionEvalOutcome.FAILED }} failed · " +
        "${cases.count { it.outcome == ActionEvalOutcome.ERROR }} errors"
}

internal fun ActionEvalCase.review(category: String?, result: ActionEvalResult? = null) = ActionEvalReviewCase(
    id, title, category, spoken, reply,
    expected = actionEvalJson.encodeToJsonElement(expected).jsonObject,
    actual = result?.let { actionEvalJson.encodeToJsonElement(it.actual).jsonObject },
    outcome = result?.outcome,
    failures = result?.failures.orEmpty(),
    requests = result?.requests,
    openingText = openingText,
)

private val ActionEvalResult.outcome: ActionEvalOutcome
    get() = when {
        actual.kind == "error" -> ActionEvalOutcome.ERROR
        failures.isEmpty() -> ActionEvalOutcome.PASSED
        else -> ActionEvalOutcome.FAILED
    }

internal fun reviewActionEvalReports(archive: ActionEvalArchive, runs: List<ActionEvalRecord>): List<ActionEvalReviewRun> {
    val suite = archive.suite
    val currentCases = (suite.cases + suite.contracts).associateBy { it.id }
    val dateFormat = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withZone(ZoneId.systemDefault())
    fun date(value: String?) = value?.let { runCatching { Instant.parse(it) }.getOrNull() }

    return buildList {
        for ((name, report) in archive.local) {
            val time = date(report.generatedAt)
            add(ActionEvalReviewRun(
                id = "local/$name",
                title = "Local checks",
                subtitle = listOfNotNull(time?.let(dateFormat::format), "Scripted and deterministic checks").joinToString(" · "),
                date = time,
                model = null,
                cases = report.checks.map { check ->
                    val test = currentCases[check.id]
                    ActionEvalReviewCase(
                        check.id, check.title, check.type.replaceFirstChar(Char::uppercase), check.spoken ?: test?.spoken,
                        check.reply ?: test?.reply, check.expected, check.actual,
                        if (check.passed) ActionEvalOutcome.PASSED else ActionEvalOutcome.FAILED, check.failures,
                    )
                },
                requests = 0,
                selected = report.checks.size,
            ))
        }
        archive.legacy?.let { legacy ->
            add(ActionEvalReviewRun(
                id = "legacy", title = "Earlier model results", subtitle = "Previously saved on this phone",
                date = null, model = null,
                cases = legacy.results.map { it.review(currentCases, suite.groups) },
                requests = legacy.requests, legacy = true,
            ))
        }
        for (record in runs) {
            val time = date(record.startedAt)
            val run = record.run
            val cases = record.cases.associateBy { it.id }
            add(ActionEvalReviewRun(
                id = record.id, title = record.model,
                subtitle = listOfNotNull(time?.let(dateFormat::format), record.scope).joinToString(" · "),
                date = time, model = record.model,
                resolverSetup = record.resolverSetup ?: "gpt-6-luna · OpenAI · Fast (Priority)",
                imageContext = record.imageContext,
                cases = run.results.map { it.review(cases, suite.groups) },
                requests = run.requests, selected = run.selected,
                status = when {
                    !record.finished -> "Interrupted"
                    run.stoppedBy == "budget" -> "Request limit reached"
                    run.stoppedBy == "cancelled" -> "Cancelled"
                    run.stoppedBy == "error" -> "Stopped with an error"
                    run.stoppedBy != null -> "Stopped · ${run.stoppedBy}"
                    else -> null
                },
            ))
        }
    }.sortedWith(compareByDescending { it.date ?: Instant.MIN })
}

private fun ActionEvalResult.review(cases: Map<String, ActionEvalCase>, groups: Map<String, String>): ActionEvalReviewCase {
    val test = cases[id]
    return when (test) {
        null -> ActionEvalReviewCase(
            id, id, null, null, null, null,
            actionEvalJson.encodeToJsonElement(actual).jsonObject, outcome,
            failures, requests,
        )
        else -> test.review(groups[test.target] ?: test.target, this)
    }
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun ActionEvalRunDetails(run: ActionEvalReviewRun, status: String?, close: () -> Unit) {
    var filter by rememberSaveable(run.id) { mutableStateOf("") }
    var selectedCase by remember(run.id) { mutableStateOf<ActionEvalReviewCase?>(null) }
    val visible = remember(run.cases, filter) { run.cases.filter { filter.isEmpty() || it.outcome?.name == filter } }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp)) {
            item("run-summary", "summary") {
                Column(Modifier.padding(bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(run.title, style = MaterialTheme.typography.titleLarge)
                    Text(run.subtitle, style = MaterialTheme.typography.bodySmall)
                    Text(run.summary, style = MaterialTheme.typography.titleSmall)
                    status?.let { Text(it, color = MaterialTheme.colorScheme.primary) }
                    if (run.legacy) {
                        Text("The previous version saved the latest result per case. Run dates and earlier attempts are unavailable.",
                            style = MaterialTheme.typography.bodySmall)
                        Text("${run.requests} OpenAI requests in the last recorded run", style = MaterialTheme.typography.bodySmall)
                    } else {
                        Text("${run.cases.size} of ${run.selected} checked · ${run.requests} OpenAI requests",
                            style = MaterialTheme.typography.bodySmall)
                        if (run.model == null) {
                            Text("Local policies and scripted routing responses. Cost $0.",
                                style = MaterialTheme.typography.bodySmall)
                        } else {
                            Text("Decisions · ${run.model}", style = MaterialTheme.typography.bodySmall)
                            run.resolverSetup?.let { Text("Action details · $it", style = MaterialTheme.typography.bodySmall) }
                            if (run.imageContext) Text("Screenshot attached", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    ActionEvalMenu(ActionEvalOutcome.entries.firstOrNull { it.name == filter }?.label ?: "All results",
                        mapOf("" to "All results") + ActionEvalOutcome.entries.associate { it.name to it.label },
                        onSelect = { filter = it })
                    if (visible.isEmpty()) Text("No cases match this filter.", style = MaterialTheme.typography.bodySmall)
                }
            }
            items(visible, key = { it.id }, contentType = { "result" }) { test ->
                ListItem(
                    modifier = Modifier.clickable { selectedCase = test },
                    headlineContent = { Text(test.title) },
                    supportingContent = test.category?.let { category -> { Text(category) } },
                    trailingContent = {
                        Text(test.outcome?.label.orEmpty(), style = MaterialTheme.typography.labelMedium,
                            color = if (test.outcome == ActionEvalOutcome.PASSED) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.error)
                    },
                )
            }
        }
        selectedCase?.let { test -> ActionEvalCaseDetails(test) { selectedCase = null } }
    }
}

@Composable
internal fun ActionEvalCaseDetails(test: ActionEvalReviewCase, close: () -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(test.title) },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                test.outcome?.let { Text(it.label, style = MaterialTheme.typography.titleSmall) }
                test.openingText?.let {
                    Text("Opening speech", style = MaterialTheme.typography.titleSmall)
                    Text(it)
                }
                test.spoken?.let {
                    Text("Test speech", style = MaterialTheme.typography.titleSmall)
                    Text(it.ifBlank { "Silence" })
                }
                test.reply?.let {
                    Text("Follow-up", style = MaterialTheme.typography.titleSmall)
                    Text(it)
                }
                test.expected?.let { EvalFields("Expected", it) }
                test.actual?.let { EvalFields("Actual", it) }
                test.failures.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
                test.requests?.let { Text("$it OpenAI requests", style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text("Close") } },
    )
}

@Composable
private fun EvalFields(title: String, fields: JsonObject) {
    Text(title, style = MaterialTheme.typography.titleSmall)
    for ((key, value) in fields) {
        val label = when (key) {
            "kind" -> "Outcome"
            "openingRoute" -> "Opening decision"
            "asked" -> "Asked for clarification"
            "exact" -> if (value is JsonPrimitive && value.isString) "Exact text" else "Direct device command"
            "literal" -> "Literal dictation"
            "revision" -> "Detected a correction"
            "domain" -> "Destination"
            "contains" -> "Includes"
            "excludes" -> "Excludes"
            "content" -> "Text"
            "question" -> "Interpreted question"
            "questionContains" -> "Question includes"
            "questionExcludes" -> "Question excludes"
            else -> key.replaceFirstChar(Char::uppercase)
        }
        val display = when (value) {
            JsonNull -> if (key == "action" && "kind" !in fields) "None" else continue
            is JsonPrimitive -> when {
                key == "action" -> value.content.replace('_', ' ')
                !value.isString && value.content == "true" -> "Yes"
                !value.isString && value.content == "false" -> "No"
                else -> value.content
            }
            is JsonArray -> if (value.isEmpty()) continue else value.joinToString { (it as? JsonPrimitive)?.content ?: it.toString() }
            else -> value.toString()
        }
        Text("$label · $display")
    }
}
