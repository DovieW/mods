package com.doview.androidmods.ui

import com.doview.androidmods.settings.ProviderUse
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.doview.androidmods.actions.ActionCloud
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.actions.ActionEvalArchive
import com.doview.androidmods.actions.ActionEvalBudget
import com.doview.androidmods.actions.ActionEvalCase
import com.doview.androidmods.actions.ActionEvalRecord
import com.doview.androidmods.actions.ActionEvalRun
import com.doview.androidmods.actions.ActionEvalStore
import com.doview.androidmods.actions.actionEvalPendingCases
import com.doview.androidmods.actions.MAX_ACTION_EVAL_REQUESTS
import com.doview.androidmods.actions.runActionEval
import com.doview.androidmods.mods
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun InstantActionEvalsScreen(resolverSettings: ActionResolverSettings) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember(context) { ActionEvalStore(context.applicationContext) }
    val loaded by produceState<Result<Pair<ActionEvalArchive, String?>>?>(null, store, resolverSettings) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val setup = if (resolverSettings == ActionResolverSettings()) null else
                    runCatching { context.mods.settings.readActionResolver(resolverSettings)?.label }.getOrNull()
                store.load() to setup
            }
        }
    }
    val data = loaded
    if (data == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    val (archive, resolverSetup) = data.getOrNull() ?: run {
        Text("Could not open the Instant Actions evals.", Modifier.padding(20.dp))
        return
    }
    val suite = archive.suite
    var modelRuns by remember(archive) { mutableStateOf(archive.modelRuns) }
    var showCases by rememberSaveable { mutableStateOf(false) }
    var group by rememberSaveable { mutableStateOf("") }
    var activeId by remember { mutableStateOf<String?>(null) }
    var reviewedId by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedCase by remember { mutableStateOf<ActionEvalReviewCase?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }
    val reports = remember(archive, modelRuns) { reviewActionEvalReports(archive, modelRuns) }
    val activeRun = modelRuns.firstOrNull { it.id == activeId }
    val cases = remember(group, suite) { suite.cases.filter { group.isEmpty() || it.target == group } }
    val pending = remember(cases, modelRuns, resolverSetup) {
        actionEvalPendingCases(cases, modelRuns, ActionCloud.ROUTING_MODEL, resolverSetup)
    }

    suspend fun checkpoint(record: ActionEvalRecord) {
        withContext(NonCancellable) {
            withContext(Dispatchers.IO) { store.save(record) }
            modelRuns = listOf(record) + modelRuns.filterNot { it.id == record.id }
        }
    }

    fun start(casesToRun: List<ActionEvalCase>) {
        if (job != null || casesToRun.isEmpty()) return
        job = scope.launch {
            try {
                val provider = withContext(Dispatchers.IO) { context.mods.settings.readOpenAi(ProviderUse.ACTIONS) }
                if (!provider.openAi || provider.token.isBlank()) {
                    context.notice("Configure OpenAI under Models & providers")
                    return@launch
                }
                val resolver = withContext(Dispatchers.IO) {
                    context.mods.settings.readActionResolver(resolverSettings)
                } ?: run {
                    context.notice("Configure the Action details provider in Instant Actions")
                    return@launch
                }
                val budget = ActionEvalBudget()
                val record = ActionEvalRecord(
                    id = UUID.randomUUID().toString(),
                    startedAt = Instant.now().toString(),
                    scope = suite.groups[group] ?: "All action types",
                    model = ActionCloud.ROUTING_MODEL,
                    cases = casesToRun,
                    run = ActionEvalRun(emptyList(), 0, casesToRun.size),
                    resolverSetup = resolverSetup,
                )
                var run = record.run
                checkpoint(record)
                activeId = record.id
                try {
                    run = runActionEval(casesToRun, provider, budget, resolver) {
                        run = it
                        checkpoint(record.copy(run = it))
                    }
                } catch (failure: CancellationException) {
                    run = run.copy(stoppedBy = "cancelled")
                    throw failure
                } catch (failure: Exception) {
                    run = run.copy(stoppedBy = "error")
                    throw failure
                } finally {
                    checkpoint(record.copy(run = run.copy(requests = budget.requests), finished = true))
                }
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                context.notice("Could not complete the model eval")
            } finally {
                activeId = null
                job = null
            }
        }
    }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            Modifier.widthIn(max = 560.dp).fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item("tabs", "tabs") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(!showCases, { showCases = false }, label = { Text("Runs (${reports.size})") })
                    FilterChip(showCases, { showCases = true }, label = { Text("Test cases (${suite.cases.size})") })
                }
            }
            if (showCases) {
                item("controls", "controls") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Model evals use synthetic text and up to $MAX_ACTION_EVAL_REQUESTS OpenAI requests per run.",
                            style = MaterialTheme.typography.bodySmall)
                        ActionEvalMenu(suite.groups[group] ?: "All action types", mapOf("" to "All action types") + suite.groups,
                            enabled = job == null, onSelect = { group = it })
                        if (job != null) {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            activeRun?.let { Text("${it.run.results.size} of ${it.run.selected} cases checked") }
                            TextButton(onClick = { job?.cancel() }) { Text("Cancel eval") }
                        } else {
                            Button(onClick = { start(pending.ifEmpty { cases }) }) {
                                Text(if (pending.size in 1 until cases.size) "Run remaining cases" else "Run model eval")
                            }
                        }
                    }
                }
                items(cases, key = { it.id }, contentType = { "case" }) { test ->
                    val category = suite.groups[test.target] ?: test.target
                    ListItem(
                        modifier = Modifier.clickable { selectedCase = test.review(category) },
                        headlineContent = { Text(test.title) },
                        supportingContent = { Text(category) },
                    )
                }
            } else {
                item("history-heading", "heading") {
                    Column(Modifier.padding(top = 4.dp, bottom = 2.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("Saved results", style = MaterialTheme.typography.titleLarge)
                        if (reports.none { it.model != null || it.legacy }) {
                            Text("No OpenAI model runs yet. Start one from Test cases.",
                                style = MaterialTheme.typography.bodySmall)
                        }
                        if (archive.unreadableReports > 0) {
                            Text("Could not read ${archive.unreadableReports} saved reports.",
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
                items(reports, key = { it.id }, contentType = { "run" }) { report ->
                    val status = if (report.id == activeId) "Running" else report.status
                    Card(onClick = { reviewedId = report.id }, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(report.title, style = MaterialTheme.typography.titleMedium)
                            Text(report.subtitle, style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(report.summary, style = MaterialTheme.typography.bodyMedium)
                            if (status != null) Text(status, style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }
    }
    reports.firstOrNull { it.id == reviewedId }?.let { report ->
        ActionEvalRunDetails(report, if (report.id == activeId) "Running" else report.status) { reviewedId = null }
    }
    selectedCase?.let { test -> ActionEvalCaseDetails(test) { selectedCase = null } }
}

@Composable
internal fun ActionEvalMenu(label: String, options: Map<String, String>, enabled: Boolean = true, onSelect: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }, enabled = enabled && options.isNotEmpty()) {
            Text(label)
            Spacer(Modifier.width(6.dp))
            Icon(painterResource(android.R.drawable.arrow_down_float), contentDescription = null,
                modifier = Modifier.size(14.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { (id, title) ->
                DropdownMenuItem(text = { Text(title) }, onClick = {
                    expanded = false
                    onSelect(id)
                })
            }
        }
    }
}
