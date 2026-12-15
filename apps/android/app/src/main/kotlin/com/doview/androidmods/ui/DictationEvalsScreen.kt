package com.doview.androidmods.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Surface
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun DictationEvalsScreen() {
    val context = LocalContext.current
    val reports by produceState<List<DictationEval>?>(null, context) {
        value = withContext(Dispatchers.IO) { loadDictationEvals(context) }
    }
    val saved = reports
    if (saved == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    val observations = remember(saved) { evalObservations(saved).groupBy(EvalObservation::setup) }
    val setups = observations.keys.toList()
    if (setups.size < 2) {
        Text("Save an eval with two model configurations to compare them.", Modifier.padding(20.dp))
        return
    }

    var firstId by rememberSaveable { mutableStateOf(setups[0].id) }
    var secondId by rememberSaveable { mutableStateOf(setups[1].id) }
    var choosing by remember { mutableStateOf<Int?>(null) }
    var matchRecordings by rememberSaveable { mutableStateOf(true) }
    var reviewedRun by remember { mutableStateOf<DictationEval?>(null) }
    var clipRun by remember { mutableStateOf<DictationEval?>(null) }
    val first = setups.firstOrNull { it.id == firstId } ?: setups.first()
    val second = setups.firstOrNull { it.id == secondId && it != first } ?: setups.first { it != first }
    val all = remember(observations, first, second) {
        EvalModelPair(observations.getValue(first), observations.getValue(second))
    }
    val matched = remember(all) { matchedEvalPair(all) }
    val matching = matchRecordings && matched.available
    val pair = if (matching) matched else all

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 560.dp).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                ModelSelector(first, "First model", Modifier.weight(1f)) { choosing = 0 }
                ModelSelector(second, "Second model", Modifier.weight(1f)) { choosing = 1 }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!matching, onClick = { matchRecordings = false }, label = { Text("All runs") })
                FilterChip(matching, onClick = { matchRecordings = true }, enabled = matched.available,
                    label = { Text("Same recordings") })
            }
            CompareModels(first, second, pair, matching)
            EvalDisclosure("Runs (${pair.runs.size})", first.id + second.id + matching) {
                pair.runs.forEach { report ->
                    ListItem(
                        modifier = Modifier.clickable { reviewedRun = report },
                        headlineContent = { Text(report.title) },
                        supportingContent = {
                            Text("${evalDate(report.date)} · ${report.paired}/${report.attempted} paired\n" +
                                "${report.batch.displayName} vs. ${report.candidate.displayName}")
                        },
                    )
                }
            }
        }
    }

    choosing?.let { side ->
        val other = if (side == 0) second else first
        val selected = if (side == 0) first else second
        ChooseEvalModel(setups.filterNot { it == other }, selected, onClose = { choosing = null }) { choice ->
            if (side == 0) firstId = choice.id else secondId = choice.id
            choosing = null
        }
    }
    reviewedRun?.let { report ->
        EvalRunDetails(report, onClose = { reviewedRun = null }, openClips = {
            reviewedRun = null
            clipRun = report
        })
    }
    clipRun?.let { report -> DictationEvalClips(report, onClose = { clipRun = null }) }
}

@Composable
private fun ModelSelector(setup: EvalModelSetup, label: String, modifier: Modifier, change: () -> Unit) {
    OutlinedCard(onClick = change, modifier = modifier) {
        Column(Modifier.padding(horizontal = 13.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
            Text(setup.name, style = MaterialTheme.typography.titleMedium)
            Text(listOfNotNull(setup.provider, setup.description).joinToString(" · "),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun ChooseEvalModel(options: List<EvalModelSetup>, selected: EvalModelSetup, onClose: () -> Unit, onSelect: (EvalModelSetup) -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Choose a model") },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 460.dp)) {
                items(options, key = { it.id }, contentType = { "model" }) { setup ->
                    ListItem(
                        modifier = Modifier.clickable { onSelect(setup) },
                        headlineContent = { Text(setup.name) },
                        supportingContent = { Text(listOfNotNull(setup.provider, setup.description).joinToString(" · ")) },
                        trailingContent = if (setup == selected) { { Text("Selected", style = MaterialTheme.typography.labelSmall) } } else null,
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Cancel") } },
    )
}

@Composable
private fun CompareModels(first: EvalModelSetup, second: EvalModelSetup, pair: EvalModelPair, matching: Boolean) {
    val a = remember(pair) { evalTotals(pair.first) }
    val b = remember(pair) { evalTotals(pair.second) }
    val percent = remember { NumberFormat.getPercentInstance().apply { maximumFractionDigits = 1 } }
    val time = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 } }
    val currency = remember {
        NumberFormat.getCurrencyInstance().apply {
            currency = Currency.getInstance("USD")
            maximumFractionDigits = 4
            roundingMode = RoundingMode.HALF_UP
        }
    }
    fun wordEdits(totals: EvalTotals): String {
        if (totals.words == 0L) return "—"
        return "${percent.format(totals.edits.toDouble() / totals.words)}\n${totals.edits} / ${totals.words}"
    }
    fun wait(totals: EvalTotals): String {
        val range = totals.runMediansMs ?: return "—"
        val start = time.format(range.first / 1_000.0)
        val end = time.format(range.last / 1_000.0)
        return if (range.first == range.last) "$start s" else "$start–$end s"
    }
    fun completion(totals: EvalTotals) = totals.completed?.let { "$it / ${totals.attempted}" } ?: "—"
    fun price(usd: BigDecimal?) = usd?.let(currency::format) ?: "—"
    val sameModel = first.model == second.model

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
            ComparisonRow("Measure", if (sameModel) "First" else shortEvalName(first.model),
                if (sameModel) "Second" else shortEvalName(second.model), header = true)
            ComparisonRow("Runs used", a.runs.toString(), b.runs.toString())
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Clips completed", completion(a), completion(b))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Word edit rate", wordEdits(a), wordEdits(b))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Run median wait", wait(a), wait(b))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Est. replay cost", price(a.replayCost), price(b.replayCost))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Rate per audio hour", price(a.typicalHourlyRate), price(b.typicalHourlyRate))
        }
        Text(
            if (matching) "Comparison uses the same recordings for both models."
            else "Each model includes its own runs. The recordings can differ.",
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall,
        )
        Text("Word edits use ${a.paired} and ${b.paired} scored clips. Wait ranges span individual run medians.",
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
}

private fun shortEvalName(model: String): String = when (model) {
    "gpt-4o-mini-transcribe" -> "4o Mini"
    "gpt-live-transcribe" -> "GPT-Live"
    "whisper-large-v3-turbo" -> "Whisper Turbo"
    else -> displayEvalModel(model)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EvalRunDetails(report: DictationEval, onClose: () -> Unit, openClips: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().heightIn(max = 650.dp).verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(report.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            RunSummary(report)
            ModelComparison(report, openClips)
            RunConfiguration(report)
            ReplayDetails(report)
        }
    }
}

@Composable
private fun evalDate(date: String): String = remember(date) {
    runCatching { LocalDate.parse(date).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) }
        .getOrDefault(date)
}

@Composable
private fun RunSummary(report: DictationEval) {
    val scheme = MaterialTheme.colorScheme
    val incomplete = report.paired < report.attempted
    val title = when {
        incomplete -> "Incomplete comparison"
        report.referenceWords == 0 || report.batch.edits == null || report.candidate.edits == null -> "Replay complete"
        report.batch.edits < report.candidate.edits -> "${report.batch.displayName} had fewer word edits"
        report.candidate.edits < report.batch.edits -> "${report.candidate.displayName} had fewer word edits"
        else -> "Both models had the same word edit rate"
    }
    Surface(
        color = if (incomplete) scheme.tertiaryContainer else scheme.primaryContainer,
        contentColor = if (incomplete) scheme.onTertiaryContainer else scheme.onPrimaryContainer,
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(horizontal = 18.dp, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            Text("${report.paired} of ${report.attempted} clips completed on both models", style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun ModelComparison(report: DictationEval, openClips: () -> Unit) {
    val percent = remember { NumberFormat.getPercentInstance().apply { maximumFractionDigits = 1 } }
    val decimal = remember { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 } }
    val dollars = remember {
        NumberFormat.getCurrencyInstance().apply {
            currency = Currency.getInstance("USD")
            minimumFractionDigits = 3
            maximumFractionDigits = 4
            roundingMode = RoundingMode.HALF_UP
        }
    }
    val hasPricing = report.batch.usdPerAudioMinute != null || report.candidate.usdPerAudioMinute != null
    fun rate(edits: Int?): String {
        if (edits == null || report.referenceWords == 0) return "—"
        return percent.format(edits.toDouble() / report.referenceWords)
    }
    fun wait(milliseconds: Int?) = milliseconds?.let { "${decimal.format(it / 1_000.0)} s" } ?: "—"
    fun completed(model: EvalModel) = model.failures?.let {
        "${(report.attempted - report.decodeFailures - it).coerceAtLeast(0)}/${report.attempted}"
    } ?: "—"
    fun price(amount: BigDecimal?) = amount?.let(dollars::format) ?: "—"
    fun replayCost(model: EvalModel, seconds: BigDecimal?): String {
        if (seconds == null) return "—"
        val estimated = model.usdPerAudioMinute
            ?.multiply(seconds)?.divide(60.toBigDecimal(), 4, RoundingMode.HALF_UP)
        return price(estimated)
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Model comparison", Modifier.weight(1f).semantics { heading() },
                style = MaterialTheme.typography.titleMedium)
            TextButton(onClick = openClips) { Text(if (report.hasClips) "Clips (${report.attempted})" else "Clips") }
        }
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
            ComparisonRow("Metric", shortEvalName(report.batch.name), shortEvalName(report.candidate.name), header = true)
            ComparisonRow("Word edit rate", rate(report.batch.edits), rate(report.candidate.edits))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Median wait", wait(report.batch.medianMs), wait(report.candidate.medianMs))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("95th percentile wait", wait(report.batch.tailMs), wait(report.candidate.tailMs))
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            ComparisonRow("Clips completed", completed(report.batch), completed(report.candidate))
            if (hasPricing) {
                HorizontalDivider(Modifier.padding(horizontal = 16.dp))
                val multiplier = if (report.fileComparison) 60.toBigDecimal() else BigDecimal.ONE
                ComparisonRow(
                    if (report.fileComparison) "Cost per audio hour" else "Cost per audio minute",
                    price(report.batch.usdPerAudioMinute?.multiply(multiplier)),
                    price(report.candidate.usdPerAudioMinute?.multiply(multiplier)),
                )
                if (report.audioSeconds != null) {
                    HorizontalDivider(Modifier.padding(horizontal = 16.dp))
                    val audioSeconds = report.audioSeconds.toBigDecimal()
                    ComparisonRow(
                        "Est. replay cost",
                        replayCost(report.batch, audioSeconds),
                        replayCost(report.candidate, if (report.fileComparison) report.candidateBillableSeconds else audioSeconds),
                    )
                }
            }
        }
        val caption = when {
            report.paired < report.attempted -> "Word edits and wait times use the ${report.paired} clips both models completed."
            report.fileComparison -> "Wait is time from file submission to final text."
            else -> "Wait is time to final text after file submission or the end-of-audio signal for Live."
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Word edits count words added, dropped, or changed compared with the saved transcript.",
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            Text(caption, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun ComparisonRow(label: String, batch: String, candidate: String, header: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    val row = if (header) Modifier.background(scheme.surfaceContainerHigh) else Modifier
    val labelStyle = if (header) MaterialTheme.typography.labelMedium else MaterialTheme.typography.bodyMedium
    val valueStyle = if (header) MaterialTheme.typography.labelLarge else MaterialTheme.typography.bodyLarge
    val valueWeight = if (header) FontWeight.SemiBold else FontWeight.Medium
    Row(
        row.fillMaxWidth().heightIn(min = 42.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1.75f), style = labelStyle, color = scheme.onSurfaceVariant)
        Text(batch, Modifier.weight(1f), textAlign = TextAlign.End, style = valueStyle, fontWeight = valueWeight)
        Text(candidate, Modifier.weight(1f), textAlign = TextAlign.End, style = valueStyle, fontWeight = valueWeight,
            color = if (header) scheme.primary else scheme.onSurface)
    }
}

@Composable
private fun RunConfiguration(report: DictationEval) {
    EvalDisclosure("Run configuration", report.id) {
        ConfigurationValue("Comparison", report.comparisonLabel)
        ConfigurationValue("File model", report.batch.name)
        ConfigurationValue(if (report.fileComparison) "Other file model" else "Live model", report.candidate.name)
        ConfigurationValue("History sample", "${report.attempted} of ${report.eligible} eligible clips")
        ConfigurationValue("Saved history entries", report.historyRows?.toString())
        ConfigurationValue("Entries without audio", report.missingAudioRows?.toString())
        ConfigurationValue("Unusable references", report.invalidReferenceRows?.takeIf { it > 0 }?.toString())
        ConfigurationValue("Audio replayed", report.audioSeconds?.let { "$it s" })
        ConfigurationValue("Parallel workers", report.workers?.toString())
        ConfigurationValue("Live replay speed", report.replaySpeed?.let { "${it}×" })
        ConfigurationValue("Live delay setting", report.liveDelay)
        ConfigurationValue("Live wait limit", report.liveWaitSeconds?.let { "$it s" })
        ConfigurationValue("Live vocabulary hints", report.keywordHints?.toString())
    }
}

@Composable
private fun ConfigurationValue(label: String, value: String?) {
    if (value == null) return
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun ReplayDetails(report: DictationEval) {
    EvalDisclosure("Replay details", report.id) {
        if (report.candidateWins != null && report.ties != null && report.candidateLosses != null) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("${report.candidate.displayName} vs. ${report.batch.displayName}", style = MaterialTheme.typography.titleSmall)
                Text("${report.candidateWins} better · ${report.ties} tied · ${report.candidateLosses} worse",
                    style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (report.batch.exact != null && report.candidate.exact != null) {
            ConfigurationValue(
                "Exact matches across ${report.paired} paired clips",
                "${shortEvalName(report.batch.name)} ${report.batch.exact} · ${shortEvalName(report.candidate.name)} ${report.candidate.exact}",
            )
        }
        if (report.groups.isNotEmpty()) {
            Column {
                Text("Word edits by clip length", Modifier.padding(bottom = 6.dp), style = MaterialTheme.typography.titleSmall)
                ComparisonRow("Length · Clips", shortEvalName(report.batch.name), shortEvalName(report.candidate.name), header = true)
                report.groups.forEach { group ->
                    ComparisonRow("${group.title} · ${group.clips}", group.batchEdits.toString(), group.candidateEdits.toString())
                }
            }
        }
        for ((label, model) in listOf(report.batch.displayName to report.batch, report.candidate.displayName to report.candidate)) {
            model.failures?.takeIf { it > 0 }?.let { count ->
                val reasons = model.failureReasons.entries.joinToString { "${it.value} ${it.key}" }
                ConfigurationValue("$label failures", listOfNotNull(count.toString(), reasons.takeIf(String::isNotBlank))
                    .joinToString(" · "))
            }
        }
        report.decodeFailures.takeIf { it > 0 }?.let { ConfigurationValue("Unreadable audio", "$it clips") }
        ConfigurationValue(
            "Reference text",
            "${report.referenceWords} words from saved transcripts. This can favor the model that originally produced them.",
        )
        report.pricingCheckedOn?.let { checkedOn ->
            val basis = if (report.candidateName == "Groq" && report.candidateBillableSeconds != null) {
                "The Groq estimate includes its 10-second billing minimum per file."
            } else {
                "Estimates use the full audio duration and published OpenAI transcription rates."
            }
            ConfigurationValue("Pricing", "$basis Rates checked ${evalDate(checkedOn)}.")
        }
    }
}

@Composable
private fun EvalDisclosure(title: String, reportId: String, content: @Composable () -> Unit) {
    var expanded by rememberSaveable(reportId) { mutableStateOf(false) }
    val scheme = MaterialTheme.colorScheme
    Card(colors = CardDefaults.cardColors(containerColor = scheme.surfaceContainerLow)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp)
                .clickable(role = Role.Button, onClickLabel = if (expanded) "Hide $title" else "Show $title") { expanded = !expanded }
                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            Text(if (expanded) "Hide" else "Show", color = scheme.primary, style = MaterialTheme.typography.labelLarge)
        }
        if (expanded) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                content()
            }
        }
    }
}
