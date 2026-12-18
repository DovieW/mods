package com.doview.androidmods.notifications

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.*
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

@Composable
internal fun RulesPage(ui: NoticeUi) {
    val rules = ui.settings.rules.sortedBy { it.kind.ordinal }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading("Filter new notifications")
            Hint("Protected alerts are skipped. VIPs win, then temporary overrides, custom rules, focus, quiet times and app defaults. The first matching rule in each group wins.")
            ActionRow {
                Button(onClick = { ui.go("rule:") }) { Text("New rule") }
                OutlinedButton(onClick = { ui.go("rule:vip") }) { Text("Add VIP") }
            }
            if (rules.isEmpty()) Hint("Start here or open a notification in History and choose Make a rule.")
        }
        items(rules, key = { it.id }) { rule -> RuleRow(ui, rule) }
        item {
            Heading("Group identical updates")
            Hint("Combine repeated copies with the same notification ID, contents and decision.")
            ActionRow {
                for (seconds in listOf(0, 10, 30, 60, 300)) {
                    FilterChip(seconds == ui.settings.duplicateSeconds, { ui.edit { it.copy(duplicateSeconds = seconds) } },
                        { Text(if (seconds == 0) "Off" else if (seconds < 60) "$seconds s" else (seconds / 60).toString() + " min") })
                }
            }
            LinkRow("How quieting works") { ui.go("quiet") }
        }
    }
}

@Composable
internal fun RuleRow(ui: NoticeUi, rule: NoticeRule) {
    val expired = rule.expires in 1..ui.now
    ListItem(modifier = Modifier.editChoice { ui.go("rule:" + rule.id) }, headlineContent = { Text(rule.name) },
        supportingContent = {
            val kind = when (rule.kind) {
                RuleKind.APP -> "App default"
                RuleKind.VIP -> "VIP"
                RuleKind.TEMPORARY -> "Temporary"
                RuleKind.CUSTOM -> "Custom"
            }
            Text(listOfNotNull(kind, rule.action.title, rule.match.app.ifEmpty { "All apps" },
                rule.window?.description(), when {
                    expired -> "Expired"
                    rule.expires > 0 -> "Until " + stamp(rule.expires)
                    else -> null
                }).joinToString(" · "))
        }, trailingContent = {
            if (!expired) AccessibleSwitch(rule.name, rule.enabled) { enabled ->
                ui.edit { settings -> settings.copy(rules = settings.rules.map {
                    if (it.id == rule.id) it.copy(enabled = enabled) else it
                }) }
            }
        })
}

private data class RulePreview(val matches: Int, val affected: Int, val examples: List<SavedNotice>)

private fun preview(settings: NotificationSettings, draft: NoticeRule, rows: List<SavedNotice>): RulePreview {
    val policy = NotificationPolicy(saveRule(settings.copy(enabled = true), draft.copy(enabled = true)))
    val affected = mutableListOf<SavedNotice>()
    var matches = 0
    var previous: Long? = null
    for (row in rows.asReversed()) {
        if (!draft.match.matches(row.input())) continue
        matches++
        val result = policy.decide(row.input(), localTime(row.posted), previousAt = previous)
        if (result.ruleId != draft.id) continue
        if (result.action == NoticeAction.ALLOW) previous = row.posted
        if (result.action == draft.action) affected += row
    }
    return RulePreview(matches, affected.size, affected.takeLast(3).reversed())
}

private fun saveRule(settings: NotificationSettings, draft: NoticeRule) = settings.copy(
    rules = if (settings.rules.none { it.id == draft.id }) settings.rules + draft
        else settings.rules.map { if (it.id == draft.id) draft else it },
)

@Composable
internal fun RuleEditor(ui: NoticeUi, arg: String) {
    val entry = arg.removePrefix("from:").toLongOrNull()?.takeIf { arg.startsWith("from:") }
    val original = ui.settings.rules.find { it.id == arg }
    val example by produceState<SavedNotice?>(null, arg) {
        if (entry != null) value = ui.dao.observe(entry).first()
    }
    if (entry != null && example == null) return Hint("Waiting for the saved notification")
    val source = example
    val created = remember { System.currentTimeMillis() }
    val defaults = NoticeMatch(
        app = source?.app ?: arg.substringAfter("app:", ""),
        channel = source?.channel.orEmpty(), sender = source?.sender.orEmpty().take(256),
    )
    val vip = arg == "vip"
    var draft by remember {
        mutableStateOf(original ?: NoticeRule(UUID.randomUUID().toString(), source?.appName.orEmpty().take(100), defaults,
            if (vip) NoticeAction.ALLOW else NoticeAction.HOLD, created, if (vip) RuleKind.VIP else RuleKind.CUSTOM))
    }
    var picking by remember { mutableStateOf(false) }
    var all by remember { mutableStateOf(false) }
    val match = draft.match
    val valid = runCatching { draft.checkValid() }.isSuccess &&
        (match != NoticeMatch() || all || draft.window != null) && (draft.expires == 0L || draft.expires > created) &&
        (original != null || ui.settings.rules.size < 512)
    if (picking) AppPicker(ui, "Match app", setOf(match.app), multiple = false, dismiss = { picking = false }) { apps ->
        val pkg = apps.firstOrNull().orEmpty()
        draft = draft.copy(match = match.copy(app = pkg, channel = if (match.app == pkg) match.channel else ""))
        picking = false
    }
    val rows by produceState(emptyList<SavedNotice>()) { value = ui.dao.examples() }
    val result by produceState<RulePreview?>(null, ui.settings, draft, rows) {
        delay(180)
        value = if (runCatching { draft.window?.checkValid() }.isFailure) null else
            withContext(Dispatchers.Default) { preview(ui.settings, draft, rows) }
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading(when { original != null -> "Edit rule"; vip -> "New VIP"; else -> "New rule" })
            Field(draft.name, "Rule name") { draft = draft.copy(name = it.take(100)) }
            Toggle("Enabled", draft.enabled) { draft = draft.copy(enabled = it) }
            LinkRow("App", match.app.ifBlank { "Any app" }) { picking = true }
            if (match.app.isNotBlank()) {
                val channels by remember(match.app) { ui.dao.channels(match.app) }.collectAsStateWithLifecycle(initialValue = emptyList())
                Field(match.channel, "Exact Android category ID") {
                    draft = draft.copy(match = match.copy(channel = it.take(1000)))
                }
                if (channels.isNotEmpty()) OptionsRow {
                    FilterChip(match.channel == "", { draft = draft.copy(match = match.copy(channel = "")) }, { Text("Any category") })
                    for (channel in channels) FilterChip(channel.channel == match.channel, {
                        draft = draft.copy(match = match.copy(channel = channel.channel))
                    }, { Text(channel.channelName) })
                }
            }
            Hint("All filled conditions must match. Text ignores capitalization. Leave a field empty for any value.")
            Field(match.sender, "Sender contains") { draft = draft.copy(match = match.copy(sender = it.take(256))) }
            Field(match.title, "Title contains") { draft = draft.copy(match = match.copy(title = it.take(256))) }
            Field(match.text, "Body contains") { draft = draft.copy(match = match.copy(text = it.take(256))) }
            if (source != null) ActionRow {
                if (source.title.isNotEmpty()) TextButton(onClick = {
                    draft = draft.copy(match = match.copy(title = source.title.take(256)))
                }) { Text("Use original title") }
                if (source.text.isNotEmpty()) TextButton(onClick = {
                    draft = draft.copy(match = match.copy(text = source.text.take(256)))
                }) { Text("Use original text") }
            }
            Hint("Rules are part of your portable settings. Avoid copying private messages into conditions.")
            Toggle("Only at certain times", draft.window != null) { draft = draft.copy(window = if (it) QuietWindow() else null) }
            draft.window?.let { window -> TimeWindowEditor(window) { draft = draft.copy(window = it) } }
            if (match == NoticeMatch() && draft.window == null && draft.kind != RuleKind.VIP)
                Toggle("Apply to every eligible alert", all) { all = it }
        }
        item {
            Heading("Action")
            if (draft.kind == RuleKind.VIP) Hint("Always allow these through Mods. Choose a person, app, category or phrase.")
            else {
                ActionRow {
                    NoticeAction.entries.forEach { action ->
                        FilterChip(action == draft.action, { draft = draft.copy(action = action) }, { Text(action.title) })
                    }
                }
                Hint(when (draft.action) {
                    NoticeAction.ALLOW -> "Leave the alert in Android."
                    NoticeAction.SNOOZE -> "Ask Android to show it again later."
                    NoticeAction.HOLD -> if (draft.window == null && draft.expires == 0L)
                        "Remove after posting. Collect in a manual or daily catch-up." else "Collect when quiet time ends."
                    NoticeAction.SILENCE -> "Clear after posting. For reliable silence, use Android settings."
                    NoticeAction.DISMISS -> "Clear after posting and keep only in History. Skip catch-ups and AI."
                })
                if (draft.action == NoticeAction.SNOOZE) {
                    Heading("Snooze duration")
                    MinuteChoices(draft.snoozeMinutes, listOf(10, 30, 60, 120)) { draft = draft.copy(snoozeMinutes = it) }
                }
                if (draft.action != NoticeAction.ALLOW) {
                    Heading("Cooldown")
                    Hint("Let the first match through, then apply the rule to repeats within this interval.")
                    MinuteChoices(draft.cooldownMinutes, listOf(0, 1, 5, 15, 60)) { draft = draft.copy(cooldownMinutes = it) }
                }
            }
            Heading("Expiration")
            ActionRow {
                for (minutes in listOf(0, 60, 480, 1440)) {
                    val expiration = if (minutes == 0) 0 else created + minutes * 60_000L
                    FilterChip(expiration == draft.expires, { draft = draft.copy(expires = expiration) },
                        { Text(if (minutes == 0) "Never" else (minutes / 60).toString() + " h") })
                }
            }
            if (draft.expires > 0) Hint((if (draft.expires <= created) "Expired · change to save" else "Until") + " " + stamp(draft.expires))
            if (original != null && original.kind == RuleKind.CUSTOM) {
                TextButton(modifier = Modifier.padding(horizontal = 12.dp), onClick = {
                    ui.edit { settings -> settings.copy(rules = listOf(original) + settings.rules.filterNot { it.id == original.id }) }
                }) { Text("Move to first custom rule") }
            }
        }
        item {
            Heading("Preview")
            result?.let {
                Hint(it.matches.toString() + " of the latest " + rows.size + " matched the filters. " +
                    it.affected + " would use this action with the rule enabled, including time and priority checks.")
                it.examples.forEach { example ->
                    Hint(example.appName + " · " + stamp(example.posted) + "\n" + example.title.take(100))
                }
            }
            ActionRow {
                Button(enabled = valid, onClick = {
                    val saved = draft.copy(name = draft.name.trim(),
                        kind = if (draft.kind == RuleKind.TEMPORARY && draft.expires == 0L) RuleKind.CUSTOM else draft.kind,
                        cooldownMinutes = if (draft.action == NoticeAction.ALLOW) 0 else draft.cooldownMinutes)
                    ui.edit { saveRule(it, saved) }
                    ui.back()
                }) { Text("Save rule") }
                OutlinedButton(onClick = ui.back) { Text("Cancel") }
                if (original != null) TextButton(onClick = {
                    ui.edit { settings -> settings.copy(rules = settings.rules.filterNot { it.id == original.id }) }
                    ui.back()
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
}

@Composable
private fun MinuteChoices(value: Int, options: List<Int>, change: (Int) -> Unit) {
    ActionRow {
        options.forEach { minutes ->
            FilterChip(value == minutes, { change(minutes) }, { Text(if (minutes == 0) "Off" else "$minutes min") })
        }
    }
}
