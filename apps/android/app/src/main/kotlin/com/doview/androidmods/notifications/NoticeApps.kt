package com.doview.androidmods.notifications

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.foundation.Image
import androidx.core.graphics.drawable.toBitmap
import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.*
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.launchableApps
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.UUID

private enum class SortApps(val label: String) {
    RECENT("Recent"), BUSY("Most today"), OVERRIDES("Overrides"), ALL("All apps"), CAN_POST("Permission on"), NO_POST("Permission off")
}

private data class ManagedApp(val pkg: String, val label: String, val volume: NoticeVolume?, val overrides: List<String>)

@Composable
private fun appList(ui: NoticeUi): List<ManagedApp> {
    val context = LocalContext.current
    val installed by produceState(emptyList<Pair<String, String>>()) {
        value = context.launchableApps()
    }
    val day = localTime(ui.now).toLocalDate()
    val volumes by remember(day) {
        ui.dao.volumes(day.atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli())
    }.collectAsStateWithLifecycle(initialValue = emptyList())
    return remember(installed, volumes, ui.settings, ui.local, ui.now) {
        val rules = ui.settings.rules.filter { it.match.app.isNotBlank() }.groupBy { it.match.app }
        val scopes = ui.settings.schedules.flatMap { it.onlyApps + it.exceptions }
        val overrides = rules.keys + ui.local.excluded + ui.local.noAi + scopes
        val observed = volumes.associateBy { it.app }
        val names = installed.toMap()
        (overrides + names.keys + observed.keys - context.packageName).map { pkg ->
            val stats = observed[pkg]
            ManagedApp(pkg, names[pkg] ?: stats?.appName ?: pkg, stats, buildList {
                if (pkg in ui.local.excluded) add("Excluded")
                else if (pkg in ui.local.noAi) add("No AI")
                if (pkg in scopes) add("Quiet times")
                rules[pkg]?.forEach { rule ->
                    add(when {
                        !rule.enabled -> "Paused"
                        rule.expires in 1..System.currentTimeMillis() -> "Expired"
                        rule.kind == RuleKind.VIP -> "VIP"
                        else -> rule.action.title
                    })
                }
            }.distinct())
        }
    }
}

// Android does not expose other apps’ full channel settings or DND exceptions.
@Suppress("DEPRECATION")
private fun Context.postingPermission(pkg: String): Boolean? {
    if (Build.VERSION.SDK_INT < 33) return null
    return runCatching {
        packageManager.getApplicationInfo(pkg, 0)
        packageManager.checkPermission(Manifest.permission.POST_NOTIFICATIONS, pkg) == PackageManager.PERMISSION_GRANTED
    }.getOrNull()
}

@Composable
private fun SourceIcon(pkg: String) {
    val context = LocalContext.current
    val image by produceState<ImageBitmap?>(null, pkg) {
        value = withContext(Dispatchers.IO) {
            runCatching { context.packageManager.getApplicationIcon(pkg).toBitmap(96, 96).asImageBitmap() }.getOrNull()
        }
    }
    Box(Modifier.size(36.dp)) { image?.let { Image(it, null, Modifier.fillMaxSize()) } }
}

@Composable
internal fun AppsPage(ui: NoticeUi) {
    val apps = appList(ui)
    val context = LocalContext.current
    var search by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf(SortApps.RECENT) }
    val packageNames = remember(apps) { apps.map { it.pkg }.toSet() }
    var revision by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { revision++; onPauseOrDispose {} }
    val permission by produceState(emptyMap<String, Boolean?>(), revision, packageNames) {
        if (Build.VERSION.SDK_INT >= 33) value = withContext(Dispatchers.IO) {
            packageNames.associateWith { context.postingPermission(it) }
        }
    }
    val visible = remember(apps, search, sort, permission) {
        val result = apps.filter { it.pkg.contains(search, true) || it.label.contains(search, true) }
        when (sort) {
            SortApps.RECENT -> result.sortedByDescending { it.volume?.latest }
            SortApps.BUSY -> result.sortedByDescending { it.volume?.recent }
            SortApps.OVERRIDES -> result.filter { it.overrides.isNotEmpty() }.sortedBy { it.label.lowercase() }
            SortApps.ALL -> result.sortedBy { it.label.lowercase() }
            SortApps.CAN_POST, SortApps.NO_POST -> result.filter {
                permission[it.pkg] == (sort == SortApps.CAN_POST)
            }.sortedBy { it.label.lowercase() }
        }
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Field(search, "Find an app") { search = it }
            OptionsRow {
                SortApps.entries.filter { Build.VERSION.SDK_INT >= 33 ||
                    it !in setOf(SortApps.CAN_POST, SortApps.NO_POST) }.forEach { option ->
                    FilterChip(option == sort, { sort = option }, { Text(option.label) })
                }
            }
            Hint(if (sort == SortApps.CAN_POST || sort == SortApps.NO_POST)
                "Android posting permission only. Channels, quiet modes and exceptions are managed in Android."
                else "Tap an app for quick controls. Overrides show your choices in Mods.")
            if (visible.isEmpty()) Hint("No matching apps")
        }
        items(visible, key = { it.pkg }) { item ->
            ListItem(
                modifier = Modifier.clickable(role = Role.Button) { ui.go("app:" + item.pkg) },
                leadingContent = { SourceIcon(item.pkg) },
                headlineContent = { Text(item.label) },
                supportingContent = {
                    Text((listOfNotNull(item.volume?.let { it.recent.toString() + " today · " + it.total + " saved" }) +
                        item.overrides + listOfNotNull(when (permission[item.pkg]) {
                            true -> "Permission on"
                            false -> "Permission off"
                            null -> null
                        })).joinToString(" · ").ifEmpty { item.pkg })
                },
                trailingContent = {
                    TextButton(onClick = { context.notificationOptions(item.pkg) }) { Text("Android") }
                },
            )
        }
    }
}

@Composable
internal fun AppPicker(
    ui: NoticeUi, title: String, selected: Set<String>, multiple: Boolean = true,
    dismiss: () -> Unit, save: (Set<String>) -> Unit,
) {
    val apps = appList(ui)
    var chosen by remember { mutableStateOf(selected) }
    var search by remember { mutableStateOf("") }
    val visible = remember(apps, search) {
        apps.filter { it.label.contains(search, true) || it.pkg.contains(search, true) }
            .sortedWith(compareByDescending<ManagedApp> { it.pkg in selected }.thenByDescending { it.volume?.latest }
                .thenBy { it.label.lowercase() })
    }
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) }, text = {
        Column {
            OutlinedTextField(search, { search = it }, label = { Text("Search apps") }, singleLine = true)
            LazyColumn(Modifier.heightIn(max = 360.dp)) {
                items(visible, key = { it.pkg }) { app ->
                    val checked = app.pkg in chosen
                    ListItem(headlineContent = { Text(app.label) }, supportingContent = { Text(app.pkg) },
                        leadingContent = { if (multiple) Checkbox(checked, null) else RadioButton(checked, null) },
                        modifier = Modifier.toggleable(checked, role = if (multiple) Role.Checkbox else Role.RadioButton) {
                            if (multiple) chosen = if (checked) chosen - app.pkg else chosen + app.pkg
                            else save(setOf(app.pkg))
                        })
                }
            }
        }
    }, confirmButton = {
        if (multiple) TextButton(onClick = { save(chosen) }) { Text("Save · " + chosen.size) }
        else TextButton(onClick = { save(emptySet()) }) { Text("Any app") }
    }, dismissButton = { TextButton(onClick = dismiss) { Text("Cancel") } })
}

@Composable
internal fun AppPage(ui: NoticeUi, pkg: String) {
    val context = LocalContext.current
    val channels by remember(pkg) { ui.dao.channels(pkg) }.collectAsStateWithLifecycle(initialValue = emptyList())
    val info = appList(ui).firstOrNull { it.pkg == pkg }
    val label = info?.label ?: pkg
    var revision by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { revision++; onPauseOrDispose {} }
    val permission by produceState("Check permission in Android", pkg, revision) {
        value = withContext(Dispatchers.IO) {
            when (context.postingPermission(pkg)) {
                true -> "Posting permission granted · check individual categories in Android"
                false -> "No posting permission reported"
                null -> "Check permission in Android"
            }
        }
    }
    val excluded = pkg in ui.local.excluded
    var delete by remember { mutableStateOf(false) }
    if (delete) ConfirmDelete("Delete history for $label?", "Related catch-up summaries will also be removed.",
        { delete = false }) { ui.runtime.remove { deleteApp(pkg) }; delete = false }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading(label)
            Hint(pkg)
            LinkRow("Android notifications", permission) { context.notificationOptions(pkg) }
            info?.volume?.let { stats ->
                LinkRow("View history", stats.recent.toString() + " today · " + stats.total + " saved · " + stats.quieted + " filtered") {
                    ui.go("history:$pkg")
                }
            }
            if (!excluded) QuickControls(ui, pkg, label)
            Heading("Privacy on this device")
            Toggle("Save and filter notifications", !excluded) { enabled ->
                ui.runtime.change { it.copy(excluded = if (enabled) it.excluded - pkg else it.excluded + pkg) }
            }
            if (!excluded) Toggle(if (ui.local.summary == null) "Eligible for AI after setup" else "Include in AI summaries",
                pkg !in ui.local.noAi) { enabled ->
                ui.runtime.change { it.copy(noAi = if (enabled) it.noAi - pkg else it.noAi + pkg) }
            }
            Hint("Excluding this app stops new history, filtering and summaries. Previously saved items stay here until deleted.")
            if (info?.volume != null)
                ActionRow { TextButton(onClick = { delete = true }) { Text("Delete app history", color = MaterialTheme.colorScheme.error) } }
        }
        val rules = ui.settings.rules.filter { it.match.app == pkg || it.match.app.isBlank() }
        item {
            Heading("Rules & overrides")
            LinkRow("Add rule", "Match a sender, category or phrase") { ui.go("rule:app:$pkg") }
        }
        items(rules, key = { "rule:" + it.id }) { rule -> RuleRow(ui, rule) }
        items(ui.settings.schedules.filter { it.enabled || pkg in it.onlyApps || pkg in it.exceptions },
            key = { "schedule:" + it.id }) { slot ->
            LinkRow(slot.name, when {
                pkg in slot.exceptions -> "Exception"
                !slot.enabled -> "Off"
                slot.applies(pkg) -> "Included"
                else -> "Outside selection"
            }) { ui.go("schedule:" + slot.id) }
        }
        if (channels.isNotEmpty()) item { Heading("Categories seen by Android Mods") }
        items(channels) { channel ->
            LinkRow(channel.channelName, channel.channel) { context.notificationOptions(pkg, channel.channel) }
        }
    }
}

@Composable
internal fun QuickControls(ui: NoticeUi, pkg: String, label: String, channel: String = "", channelName: String = "") {
    val context = LocalContext.current
    val match = NoticeMatch(pkg)
    val overrides = ui.settings.rules.filter { it.match == match && it.kind != RuleKind.CUSTOM }
    val active = overrides.filter { it.inEffect(localTime(ui.now)) }
    fun set(kind: RuleKind, action: NoticeAction, category: String = "") {
        val now = System.currentTimeMillis()
        val name = when (kind) {
            RuleKind.TEMPORARY -> "Quiet for 1 hour"
            RuleKind.VIP -> "Always allow"
            else -> action.title
        }
        val rule = NoticeRule(UUID.randomUUID().toString(), (name + " · " + label).take(100),
            match.copy(channel = category), action, now, kind,
            expires = if (kind == RuleKind.TEMPORARY) now + 3_600_000L else 0)
        ui.edit { settings ->
            settings.copy(rules = listOf(rule) + settings.rules.filterNot {
                it.match == rule.match && (it.kind == kind || it.kind == RuleKind.TEMPORARY)
            })
        }
    }
    Heading("Quick controls")
    if (active.isNotEmpty()) Hint(active.joinToString(" · ") { it.name })
    if (active.any { it.kind == RuleKind.VIP }) Hint("Clear the VIP override to quiet this app.")
    ActionRow {
        FilledTonalButton(enabled = active.none { it.kind == RuleKind.VIP },
            onClick = { set(RuleKind.TEMPORARY, NoticeAction.HOLD) }) { Text("Quiet for 1 hour") }
        OutlinedButton(onClick = { set(RuleKind.VIP, NoticeAction.ALLOW) }) { Text("Always allow") }
        OutlinedButton(enabled = active.none { it.kind == RuleKind.VIP },
            onClick = { set(RuleKind.APP, NoticeAction.SILENCE) }) { Text("Silence in Mods") }
        if (active.any { it.kind == RuleKind.TEMPORARY }) TextButton(onClick = {
            ui.edit { settings -> settings.copy(rules = settings.rules.filterNot {
                it.match == match && it.kind == RuleKind.TEMPORARY
            }) }
        }) { Text("End quiet time") }
        if (overrides.any { it.kind == RuleKind.APP || it.kind == RuleKind.VIP }) TextButton(onClick = {
            ui.edit { settings -> settings.copy(rules = settings.rules.filterNot { it.match == match && it.kind != RuleKind.CUSTOM }) }
        }) { Text("Clear overrides") }
    }
    Hint("Quiet holds alerts for a catch-up. For reliable silence, use Android settings.")
    if (channel.isNotBlank()) {
        LinkRow("Android category", channelName) { context.notificationOptions(pkg, channel) }
        ActionRow {
            OutlinedButton(onClick = { set(RuleKind.APP, NoticeAction.SILENCE, channel) }) { Text("Silence this category in Mods") }
        }
    }
}
