package com.doview.androidmods.links

import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.doview.androidmods.core.LinkRouting
import com.doview.androidmods.core.SiteRule
import com.doview.androidmods.core.WebLink
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.open
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@Composable
internal fun LinkScreen(routing: LinkRouting, edit: ((LinkRouting) -> LinkRouting) -> Unit) {
    val context = LocalContext.current
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        refresh++
        onPauseOrDispose { }
    }
    val apps by produceState(LinkApps(), refresh, routing.enabled) {
        value = withContext(Dispatchers.IO) { context.linkApps() }
    }
    var query by rememberSaveable { mutableStateOf("") }
    var rules by rememberSaveable { mutableStateOf(false) }
    var editing by remember { mutableStateOf<SiteRule?>(null) }
    val browser = when (val id = apps.defaultId) {
        context.packageName -> "Android Mods"
        else -> apps.browsers.firstOrNull { it.id == id }?.name ?: "Choose a browser"
    }
    fun name(id: String) = if (id == SiteRule.ASK) "Ask each time" else
        apps.browsers.find { it.id == id }?.name ?: apps.apps.find { it.app.id == id }?.app?.name ?: id
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            LinkRow("Default browser", browser) { context.open(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS) }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!rules, { rules = false }, label = { Text("App defaults") })
                FilterChip(rules, { rules = true }, label = { Text("Site rules · ${routing.rules.size}") })
            }
        }
        if (!rules) {
            item {
                if (apps.apps.any { it.app.id == GITHUB }) {
                    Text("github.com → " + (apps.githubDestination ?: "Choose an app"), style = MaterialTheme.typography.titleMedium)
                    Text("Prefer Chrome? Make it your default browser. Tap GitHub below and choose In your browser or turn off Open supported links.",
                        style = MaterialTheme.typography.bodyMedium)
                    Spacer(Modifier.height(12.dp))
                }
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("Find an app or domain") })
            }
            val hasDomains = apps.apps.any { it.domains.isNotEmpty() }
            val filtered = apps.apps.filter { row ->
                if (query.isBlank()) row.domains.isNotEmpty() || row.app.id == GITHUB || !hasDomains
                else row.app.id.contains(query, true) || row.app.name.contains(query, true) ||
                    row.domains.any { it.contains(query, true) }
            }
            items(filtered, key = { it.app.id }) { row ->
                val status = when {
                    row.domains.isEmpty() || row.allowed == null -> "Open by default"
                    row.allowed -> "Supported links on"
                    else -> "In your browser"
                }
                val sites = row.domains.sortedByDescending { query.isNotBlank() && it.contains(query, true) }
                    .take(3).joinToString(", ")
                LinkRow(row.app.name, if (sites.isBlank()) status else "$status · $sites") {
                    context.openAssociation(row.app.id)
                }
            }
            if (filtered.isEmpty() && query.isNotBlank()) item { Text("No matching apps") }
        } else {
            item {
                Toggle("Route web links", routing.enabled) { on -> edit { it.copy(enabled = on) } }
                Text(when {
                    !routing.enabled -> "Enable routing to make Android Mods available as a browser. Your rules stay saved when off."
                    apps.defaultId != context.packageName -> "Choose Android Mods as the default browser above to apply rules automatically."
                    else -> "Routing is active. Choose another default browser before switching it off."
                }, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
                Text("Android checks verified apps first. Turn off their supported links in App defaults if a rule is bypassed.",
                    style = MaterialTheme.typography.bodyMedium)
                Destination("Other links", routing.fallback, apps.browsers) { id -> edit { it.copy(fallback = id) } }
            }
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(enabled = routing.rules.size < 100, onClick = { editing = SiteRule("", routing.fallback) }) {
                        Text("Add rule")
                    }
                    if (apps.browsers.any { it.id == "com.android.chrome" } && routing.rules.none { it.host == "github.com" && it.path == "/" }) {
                        TextButton(enabled = routing.rules.size < 100, onClick = {
                            editing = SiteRule("github.com", "com.android.chrome", subdomains = true)
                        }) { Text("GitHub → Chrome") }
                    }
                }
            }
            items(routing.rules) { rule ->
                val prefix = if (rule.subdomains) "*." else ""
                LinkRow(prefix + rule.host + rule.path.takeUnless { it == "/" }.orEmpty(), name(rule.destination)) {
                    editing = rule
                }
            }
            item { Text("The most specific domain wins, then the longest matching path.", style = MaterialTheme.typography.bodySmall) }
        }
    }
    editing?.let { original ->
        RuleEditor(original, routing.rules, apps, dismiss = { editing = null }) { replacement ->
            edit { current ->
                val next = current.rules - original
                current.copy(rules = if (replacement == null) next else next + replacement)
            }
            editing = null
        }
    }
}

@Composable
private fun Destination(title: String, id: String, handlers: List<Handler>, select: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val options = listOf(Handler(SiteRule.ASK, "Ask each time")) + handlers
    Box {
        LinkRow(title, options.firstOrNull { it.id == id }?.name ?: "$id · unavailable") { expanded = true }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            options.forEach { choice ->
                DropdownMenuItem(text = {
                    Column {
                        Text(choice.name)
                        if (choice.id != SiteRule.ASK) Text(choice.id, style = MaterialTheme.typography.bodySmall)
                    }
                }, onClick = { expanded = false; select(choice.id) })
            }
        }
    }
}

@Composable
private fun RuleEditor(
    original: SiteRule, rules: List<SiteRule>, apps: LinkApps, dismiss: () -> Unit, save: (SiteRule?) -> Unit,
) {
    val context = LocalContext.current
    val exists = original in rules
    var address by remember { mutableStateOf(original.host + original.path.takeUnless { it == "/" }.orEmpty()) }
    var subdomains by remember { mutableStateOf(original.subdomains) }
    var target by remember { mutableStateOf(original.destination) }
    val raw = address.trim()
    val link = WebLink.parse(if ("://" in raw) raw else "https://$raw")
    val rule = link?.let { SiteRule(it.host, target, it.path.trimEnd('/').ifEmpty { "/" }, subdomains) }?.takeIf { it.valid() }
    val duplicate = rules.any { it != original && it.copy(destination = target) == rule }
    val choices by produceState(apps.browsers, apps, link) {
        value = apps.browsers
        if (link != null && rule != null) {
            delay(200)
            val matching = withContext(Dispatchers.IO) {
                val url = "https://${link.host}${link.path}"
                val candidates = apps.apps.filter { app -> app.domains.any {
                    it.equals(link.host, true) || (it.startsWith("*.") && link.host.endsWith(it.drop(1), true))
                } }
                context.handlers(url) + candidates.flatMap { context.handlers(url, it.app.id) }
            }
            value = (apps.browsers + matching).distinctBy { it.id }
        }
    }
    AlertDialog(onDismissRequest = dismiss, title = { Text(if (exists) "Edit rule" else "New site rule") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(address, { address = it }, label = { Text("Domain or URL") },
                    placeholder = { Text("github.com/owner") }, singleLine = true,
                    isError = duplicate || (rule == null && address.isNotBlank()))
                Text(when {
                    duplicate -> "That rule already exists."
                    rule == null -> "Enter a domain and an optional path."
                    else -> "Matches ${rule.host}${rule.path} and paths below it. Query and fragment are ignored."
                }, style = MaterialTheme.typography.bodySmall)
                Toggle("Include subdomains", subdomains) { subdomains = it }
                Destination("Open with", target, choices) { target = it }
                if (exists) TextButton(onClick = { save(null) }) { Text("Delete rule") }
            }
        },
        confirmButton = {
            TextButton(enabled = rule != null && !duplicate && (target == SiteRule.ASK || choices.any { it.id == target }),
                onClick = { rule?.let(save) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = dismiss) { Text("Cancel") } },
    )
}
