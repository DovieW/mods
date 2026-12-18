package com.doview.androidmods.notifications

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.paging.LoadState
import androidx.paging.compose.LazyPagingItems
import androidx.paging.compose.collectAsLazyPagingItems
import androidx.paging.compose.itemKey
import com.doview.androidmods.core.*
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.notice
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun HistoryPage(ui: NoticeUi, pkg: String) {
    var search by rememberSaveable { mutableStateOf("") }
    var query by remember { mutableStateOf(search) }
    var action by rememberSaveable { mutableStateOf("") }
    var removed by rememberSaveable { mutableStateOf(false) }
    var group by rememberSaveable { mutableStateOf(GroupBy.DATE) }
    var selection by remember { mutableStateOf<Set<Long>?>(null) }
    var delete by remember { mutableStateOf(false) }
    LaunchedEffect(search) { delay(200); query = search }
    val filter = NoticeFilter(search = query, action = action, removed = removed, app = pkg, group = group)
    val rows = remember(filter) { ui.history.page(filter) }.collectAsLazyPagingItems()
    if (delete) ConfirmDelete("Delete selected notifications?", "Related AI summaries will also be removed.",
        { delete = false }) {
        val ids = selection.orEmpty()
        ui.runtime.remove { ids.chunked(400).forEach { delete(it) } }
        selection = null
        delete = false
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            if (pkg.isNotBlank()) Heading(pkg)
            Field(search, "Search notifications") { search = it.take(200) }
            OptionsRow {
                FilterChip(action.isBlank() && !removed, { action = ""; removed = false }, { Text("All") })
                FilterChip(removed, { removed = !removed }, { Text("Removed") })
                NoticeAction.entries.forEach { option ->
                    FilterChip(action == option.name, { action = if (action == option.name) "" else option.name },
                        { Text(option.title) })
                }
            }
            OptionsRow {
                GroupBy.entries.forEach { option ->
                    FilterChip(group == option, { group = option }, { Text(option.label) })
                }
                TextButton(onClick = { selection = if (selection == null) emptySet() else null }) {
                    Text(if (selection == null) "Select" else "Cancel")
                }
            }
            selection?.let { chosen ->
                ActionRow {
                    TextButton(onClick = { delete = true }, enabled = chosen.isNotEmpty()) {
                        Text("Delete " + chosen.size + " selected", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
            PageStatus(rows, "No matching alerts. History starts with new notifications after setup.")
        }
        items(rows.itemCount, key = rows.itemKey { it.id }) { index ->
            val row = rows[index] ?: return@items
            if (index == 0 || rows.peek(index - 1)?.group(group) != row.group(group)) Heading(row.group(group))
            NoticeRow(row, selection?.contains(row.id)) {
                val current = selection
                if (current == null) ui.go("item:" + row.id)
                else selection = if (row.id in current) current - row.id else current + row.id
            }
        }
    }
}

private fun SavedNotice.group(by: GroupBy) = when (by) {
    GroupBy.DATE -> localTime(posted).toLocalDate().toString()
    GroupBy.APP -> appName
    GroupBy.CONVERSATION -> listOf(appName, sender.ifEmpty { title }).filter { it.isNotBlank() }.joinToString(" · ")
}

@Composable
private fun PageStatus(items: LazyPagingItems<*>, empty: String) {
    when (items.loadState.refresh) {
        is LoadState.Error -> LinkRow("Could not read history", "Try again") { items.retry() }
        LoadState.Loading -> if (items.itemCount == 0) LinearProgressIndicator(Modifier.fillMaxWidth())
        is LoadState.NotLoading -> if (items.itemCount == 0) Hint(empty)
    }
}

@Composable
internal fun NoticeRow(row: SavedNotice, checked: Boolean? = null, open: () -> Unit) {
    val modifier = if (checked == null) Modifier.clickable(role = Role.Button, onClick = open)
        else Modifier.toggleable(checked, role = Role.Checkbox, onValueChange = { open() })
    ListItem(modifier = modifier,
        overlineContent = {
            Text(row.appName + " · " + stamp(row.posted) + if (row.repeats > 1) " · ×" + row.repeats else "")
        },
        headlineContent = {
            Text(row.title.ifBlank { row.sender.ifBlank { row.channelName } }, maxLines = 2,
                overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
        },
        supportingContent = {
            Column {
                if (row.text.isNotBlank()) Text(row.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
                if (row.action != NoticeAction.ALLOW.name || row.removed > 0) Text(
                    NoticeAction.valueOf(row.action).title + if (row.removed > 0) " · Removed" else "",
                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
        },
        trailingContent = checked?.let { { Checkbox(it, onCheckedChange = null) } })
    HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
}

@Composable
internal fun NoticePage(ui: NoticeUi, id: Long) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val entry by remember(id) { ui.dao.observe(id) }.collectAsStateWithLifecycle(initialValue = null)
    val row = entry ?: return Hint("No notification available")
    var delete by remember { mutableStateOf(false) }
    if (delete) ConfirmDelete("Delete this notification?", "Any AI summary containing it will also be removed.",
        { delete = false }) { ui.runtime.remove { delete(listOf(id)) }; ui.back() }
    LazyColumn(contentPadding = PaddingValues(bottom = 28.dp)) {
        item {
            Heading(row.appName + " · " + stamp(row.posted))
            if (row.sender.isNotBlank() && row.sender != row.title) Hint(row.sender)
            Text(row.title, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.titleLarge)
            if (row.text.isNotEmpty()) Text(row.text, Modifier.padding(16.dp))
            ActionRow {
                Button(onClick = {
                    scope.launch {
                        val live = ui.runtime.currentIntent(row)
                        val opened = live != null && runCatching { live.send() }.isSuccess
                        if (!opened) {
                            val launched = runCatching {
                                val intent = context.packageManager.getLaunchIntentForPackage(row.app) ?: return@runCatching false
                                context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                true
                            }.getOrDefault(false)
                            if (!launched) context.notice("The original and app are unavailable")
                            else context.notice("Original unavailable. Opened the app.")
                        }
                    }
                }) { Text("Open original") }
                OutlinedButton(onClick = { ui.go("rule:from:$id") }) { Text("Make a rule") }
            }
            Heading("Why this happened")
            Hint(NoticeAction.valueOf(row.action).title + " · " + row.reason)
            Hint(row.outcome + if (row.removed > 0) " · Removed " + stamp(row.removed) else "")
            if (row.repeats > 1) Hint("Grouped " + row.repeats + " identical updates")
            if (row.rule != null && ui.settings.rules.any { it.id == row.rule })
                LinkRow("Edit matching rule") { ui.go("rule:" + row.rule) }
            if (row.digest > 0) LinkRow("View catch-up") { ui.go("catch:" + row.digest) }
            QuickControls(ui, row.app, row.appName, row.channel, row.channelName)
            LinkRow("Manage " + row.appName, row.app) { ui.go("app:" + row.app) }
            ActionRow { TextButton(onClick = { delete = true }) { Text("Delete", color = MaterialTheme.colorScheme.error) } }
        }
    }
}

@Composable
internal fun CatchUpRow(row: CatchUp, ui: NoticeUi) {
    ListItem(modifier = Modifier.clickable(role = Role.Button) { ui.go("catch:" + row.id) },
        overlineContent = { Text(stamp(row.created) + if (row.reviewed) " · Reviewed" else if (row.remindAt > 0) " · Later" else " · New") },
        headlineContent = { Text(row.title + " · " + row.count, fontWeight = FontWeight.Medium) },
        supportingContent = {
            Text(row.summary.ifBlank { row.status.ifBlank { "Review by app" } }, maxLines = 3, overflow = TextOverflow.Ellipsis)
        })
}

@Composable
internal fun CatchUps(ui: NoticeUi) {
    val rows = remember { ui.history.digests() }.collectAsLazyPagingItems()
    val pending by remember { ui.dao.pending() }.collectAsStateWithLifecycle(initialValue = 0)
    LazyColumn(contentPadding = PaddingValues(bottom = 20.dp)) {
        item {
            ActionRow {
                Button(enabled = pending > 0, onClick = { ui.runtime.catchUp { ui.go("catch:$it") } }) {
                    Text("Catch up now · $pending")
                }
            }
            Hint("Includes new alerts, even during quiet time. Dismissed-by-rule alerts stay in History. Each original belongs to one catch-up.")
            PageStatus(rows, "Your first catch-up will appear here.")
        }
        items(rows.itemCount, key = rows.itemKey { it.id }) { index -> rows[index]?.let { CatchUpRow(it, ui) } }
    }
}

@Composable
internal fun DigestPage(ui: NoticeUi, id: Long) {
    val entry by remember(id) { ui.dao.digest(id) }.collectAsStateWithLifecycle(initialValue = null)
    val digest = entry ?: return Hint("No catch-up available")
    val apps by remember(id) { ui.dao.groups(id) }.collectAsStateWithLifecycle(initialValue = emptyList())
    val running by ui.runtime.summarizing.collectAsStateWithLifecycle()
    var app by rememberSaveable { mutableStateOf("") }
    var delete by remember { mutableStateOf(false) }
    val rows = remember(id, app) {
        ui.history.page(NoticeFilter(group = GroupBy.APP, app = app, digest = id))
    }.collectAsLazyPagingItems()
    if (delete) ConfirmDelete("Delete this catch-up?", "Its summary and all " + digest.count +
        " original notifications will be removed from this device.", { delete = false }) {
        ui.runtime.remove { deleteOriginals(id) }
        ui.back()
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading(digest.title + " · " + stamp(digest.created))
            if (id in running) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (digest.summary.isNotBlank()) Text(digest.summary, Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
            if (digest.status.isNotBlank()) Hint(digest.status)
            Hint(digest.count.toString() + (if (digest.count == 1) " notification" else " notifications") +
                " · " + apps.size + (if (apps.size == 1) " app" else " apps") +
                if (digest.remindAt > 0) " · Reminder " + stamp(digest.remindAt) else "")
            ActionRow {
                FilledTonalButton(onClick = { ui.runtime.review(id, !digest.reviewed) }) {
                    Text(if (digest.reviewed) "Mark unread" else "Mark reviewed")
                }
                if (ui.ready && ui.local.notify) OutlinedButton(onClick = { ui.runtime.review(id, false, later = true) }) {
                    Text("Remind in 1 hour")
                }
                if (ui.ready && ui.local.summary != null && id !in running)
                    TextButton(onClick = { ui.runtime.retry(id) }) {
                        Text(if (digest.summary.isEmpty()) "Summarize" else "Regenerate")
                    }
            }
            if (apps.size > 1) OptionsRow {
                FilterChip(app.isBlank(), { app = "" }, { Text("All apps") })
                apps.forEach { source ->
                    FilterChip(app == source.app, { app = if (app == source.app) "" else source.app },
                        { Text(source.appName + " · " + source.total) })
                }
            }
            PageStatus(rows, "No originals for this app.")
        }
        items(rows.itemCount, key = rows.itemKey { it.id }) { index ->
            val row = rows[index] ?: return@items
            if (index == 0 || rows.peek(index - 1)?.app != row.app)
                LinkRow(row.appName, "Manage notifications") { ui.go("app:" + row.app) }
            NoticeRow(row) { ui.go("item:" + row.id) }
        }
        item {
            ActionRow { TextButton(onClick = { delete = true }) { Text("Delete catch-up", color = MaterialTheme.colorScheme.error) } }
        }
    }
}
