package com.doview.androidmods.notifications

import android.Manifest
import android.app.TimePickerDialog
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.notice
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal typealias NoticeEditor = ((NotificationSettings) -> NotificationSettings) -> Unit

internal class NoticeUi(
    val settings: NotificationSettings,
    val local: LocalNotices,
    val runtime: NotificationRuntime,
    val edit: NoticeEditor,
    val ready: Boolean,
    val now: Long,
    val go: (String) -> Unit,
    val back: () -> Unit,
    val navigate: ((String?) -> Unit)?,
) {
    val history get() = runtime.history
    val dao get() = history.notices()
}

private val destinations = linkedMapOf(
    "today" to "Overview", "history" to "History", "apps" to "Apps", "schedules" to "Quiet times",
    "rules" to "Rules", "digests" to "Catch-ups", "privacy" to "Privacy & AI",
)

@Composable
internal fun NotificationScreen(
    settings: NotificationSettings, navigate: ((String?) -> Unit)?,
    initialDigest: Long? = null, close: () -> Unit = {}, edit: NoticeEditor,
) {
    val context = LocalContext.current
    val runtime = context.mods.notices
    val local by runtime.local.collectAsStateWithLifecycle()
    val connected by runtime.connected.collectAsStateWithLifecycle()
    val error by runtime.problem.collectAsStateWithLifecycle()
    val refreshed by runtime.lastRefresh.collectAsStateWithLifecycle()
    var resumed by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LifecycleResumeEffect(runtime) { resumed = System.currentTimeMillis(); onPauseOrDispose {} }
    var stack by rememberSaveable { mutableStateOf<List<String>>(listOf(initialDigest?.let { "catch:$it" } ?: "today")) }
    val route = stack.last()
    val holder = rememberSaveableStateHolder()
    val go: (String) -> Unit = { target ->
        if (target != stack.last()) stack = stack + target
    }
    val back: () -> Unit = {
        if (stack.size > 1) {
            holder.removeState(stack.last())
            stack = stack.dropLast(1)
        } else close()
    }
    BackHandler(stack.size > 1 || initialDigest != null) { back() }
    LaunchedEffect(runtime) { runtime.load() }
    Column(Modifier.fillMaxSize()) {
        if (route in destinations) {
            ScrollableTabs(destinations, route) { target -> stack = listOf(target) }
        } else if (initialDigest != null) {
            TextButton(onClick = back) { Text(if (stack.size > 1) "Back" else "Close") }
        }
        error?.let { message ->
            ListItem(headlineContent = { Text(message, color = MaterialTheme.colorScheme.error) },
                trailingContent = { TextButton(onClick = { runtime.problem.value = null }) { Text("Dismiss") } })
        }
        val device = local
        if (device == null) {
            if (error == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            return@Column
        }
        val ui = NoticeUi(settings, device, runtime, edit, connected && settings.enabled, maxOf(refreshed, resumed), go, back, navigate)
        val arg = route.substringAfter(':', "")
        holder.SaveableStateProvider(route) {
            when (route.substringBefore(':')) {
                "today" -> Overview(ui)
                "privacy" -> PrivacyPage(ui)
                "apps" -> AppsPage(ui)
                "app" -> AppPage(ui, arg)
                "history" -> HistoryPage(ui, arg)
                "item" -> NoticePage(ui, arg.toLong())
                "schedules" -> SchedulesPage(ui)
                "schedule" -> ScheduleEditor(ui, arg)
                "rules" -> RulesPage(ui)
                "rule" -> RuleEditor(ui, arg)
                "digests" -> CatchUps(ui)
                "catch" -> DigestPage(ui, arg.toLong())
                "quiet" -> QuietGuide(ui)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScrollableTabs(tabs: Map<String, String>, current: String, select: (String) -> Unit) {
    PrimaryScrollableTabRow(selectedTabIndex = tabs.keys.indexOf(current), edgePadding = 4.dp) {
        tabs.forEach { (key, label) ->
            Tab(selected = key == current, onClick = { select(key) }, text = { Text(label, maxLines = 1) })
        }
    }
}

@Composable
internal fun Heading(label: String) {
    Text(label, Modifier.padding(horizontal = 16.dp, vertical = 10.dp), style = MaterialTheme.typography.titleMedium,
        color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
}

@Composable
internal fun Hint(content: String) {
    Text(content, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun ActionRow(content: @Composable FlowRowScope.() -> Unit) {
    FlowRow(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

@Composable
internal fun OptionsRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = content)
}

@Composable
internal fun Field(value: String, label: String, lines: Int = 1, change: (String) -> Unit) {
    OutlinedTextField(value, change, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 5.dp),
        label = { Text(label) }, singleLine = lines == 1, maxLines = lines)
}

@Composable
internal fun ConfirmDelete(title: String, message: String, dismiss: () -> Unit, delete: () -> Unit) {
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = delete) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = dismiss) { Text("Cancel") } })
}

internal fun localTime(millis: Long): ZonedDateTime = Instant.ofEpochMilli(millis).atZone(ZoneId.systemDefault())
internal fun clockTime(minute: Int) = LocalTime.of(minute / 60, minute % 60)
    .format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
internal fun stamp(at: Long) = localTime(at).format(DateTimeFormatter.ofPattern("MMM d · h:mm a"))
internal fun Context.pickTime(minute: Int, change: (Int) -> Unit) {
    TimePickerDialog(this, { _, hour, min -> change(hour * 60 + min) }, minute / 60, minute % 60,
        android.text.format.DateFormat.is24HourFormat(this)).show()
}

internal fun Context.trySettings(vararg options: Intent) {
    for (option in options) if (runCatching { startActivity(option) }.isSuccess) return
    notice("This setting is unavailable on your device")
}

internal fun Context.notificationOptions(pkg: String, channel: String? = null) {
    val app = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
    val detail = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", pkg, null))
    if (channel == null) trySettings(app, detail)
    else trySettings(Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
        .putExtra(Settings.EXTRA_CHANNEL_ID, channel), app, detail)
}

private fun Context.listenerOptions() {
    val list = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
    if (Build.VERSION.SDK_INT >= 30) trySettings(Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
        .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, ComponentName(this, NoticeListener::class.java)
            .flattenToString()), list)
    else trySettings(list)
}

@Composable
private fun Overview(ui: NoticeUi) {
    val context = LocalContext.current
    val settings = ui.settings
    val now = ui.now
    val focus = ui.local.focusUntil > now
    val paused = ui.local.pauseUntil > now
    val ongoing = settings.schedules.filter { it.enabled && it.window.active(localTime(now)) }
    val pending by remember { ui.dao.pending() }.collectAsStateWithLifecycle(initialValue = 0)
    val latest by remember { ui.dao.latestDigest() }.collectAsStateWithLifecycle(initialValue = null)
    var granted by remember { mutableStateOf(false) }
    var canPost by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { refresh++; onPauseOrDispose {} }
    LaunchedEffect(refresh, ui.ready) {
        val status = withContext(Dispatchers.IO) { context.hasNoticeAccess() to context.catchUpAlertsAllowed() }
        granted = status.first
        canPost = status.second
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { refresh++ }
    LazyColumn(contentPadding = PaddingValues(bottom = 32.dp)) {
        item {
            Toggle("Notification Manager", settings.enabled) { enabled -> ui.edit { it.copy(enabled = enabled) } }
            Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(when {
                        !settings.enabled -> "Keep a local notification history"
                        !granted -> "Allow notification access"
                        !ui.ready -> "Waiting for Android"
                        paused -> "Filtering paused"
                        focus -> "Quiet focus"
                        ongoing.isNotEmpty() -> ongoing.joinToString { it.name }
                        else -> "Listening on this device"
                    }, style = MaterialTheme.typography.titleLarge)
                    Text(when {
                        !settings.enabled || !granted -> "When enabled with access, new eligible alerts are saved here until you delete them. AI is optional."
                        !ui.ready -> "Check access for Android Mods · Notification Manager. Reconnect if needed."
                        paused -> "Saving history without filtering until " + stamp(ui.local.pauseUntil)
                        focus -> "Holding alerts until " + stamp(ui.local.focusUntil)
                        else -> "$pending new since your last catch-up"
                    }, style = MaterialTheme.typography.bodyMedium)
                    if (settings.enabled && !ui.ready) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { context.listenerOptions() }) { Text("Open notification access") }
                            if (granted) FilledTonalButton(onClick = { ui.runtime.reconnect() }) { Text("Reconnect") }
                        }
                    }
                    if (ui.ready) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { ui.runtime.catchUp { ui.go("catch:$it") } }, enabled = pending > 0) {
                                Text("Catch up now")
                            }
                            FilledTonalButton(onClick = { ui.runtime.toggleFocus() }) {
                                Text(if (focus) "End focus" else "Focus · " + ui.local.focusMinutes + " min")
                            }
                        }
                    }
                }
            }
        }
        if (ui.ready) {
            item {
                if (!canPost && ui.local.notify) LinkRow("Allow catch-up alerts", "Catch-ups are still saved here") {
                    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                    else context.notificationOptions(context.packageName, CATCH_UP_CHANNEL)
                }
                LinkRow(if (paused) "Resume filtering" else "Pause filtering for 1 hour",
                    "Keep saving history while paused") {
                    ui.runtime.change { it.copy(pauseUntil = if (paused) 0 else System.currentTimeMillis() + 3_600_000L) }
                }
            }
        }
        item {
            LinkRow("Review apps", "Recent senders, quiet rules and overrides") { ui.go("apps") }
            LinkRow("Plan quiet time", "Hours, exceptions and daily catch-up") { ui.go("schedules") }
            LinkRow("Silence notifications in Android", "A rule can clear a posted alert after it has already sounded") { ui.go("quiet") }
            LinkRow("Privacy & AI", if (ui.local.summary == null) "Local history · AI summaries off"
                else "Automatic summaries configured · review exclusions") { ui.go("privacy") }
        }
        latest?.let { batch ->
            item { Heading("Latest catch-up"); CatchUpRow(batch, ui) }
        }
        item {
            LinkRow("All catch-ups", "Originals grouped by app") { ui.go("digests") }
            LinkRow("Android notification access", if (granted) "Granted · change access" else "Not granted") {
                context.listenerOptions()
            }
        }
    }
}

@Composable
private fun QuietGuide(ui: NoticeUi) {
    val context = LocalContext.current
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading("Prevent sound and vibration")
            Hint("For one noisy app, choose it below. Open its Android notifications and set the category to Silent. Turn off vibration and pop-ups there too, if offered.")
            LinkRow("Choose an app", "App and category settings") { ui.go("apps") }
            Hint("For reliable quiet hours, create a matching schedule in Android Modes or Do Not Disturb. Add priority people, apps and alarms there. Check what Android hides during the mode.")
            LinkRow("Open Do Not Disturb", "Set schedules and exceptions in Android") {
                context.trySettings(Intent("android.settings.ZEN_MODE_SETTINGS"), Intent(Settings.ACTION_SOUND_SETTINGS))
            }
            ui.navigate?.let { navigate -> LinkRow("Smart DND", "Review other Android Mods rules") { navigate(ModId.SMART_DND.id) } }
            Heading("What rules can do")
            Hint("Allow leaves the alert alone. Silence requests removal after posting. Dismiss also skips catch-ups. Hold saves alerts for a catch-up. Snooze asks Android to bring it back later.")
            Hint("An alert may sound or appear first. Android can refuse a request. Turning off an app's notifications entirely prevents saving them here. Android Mods can’t override a native block or see every system exception.")
            Hint("Calls, alarms, ongoing tasks, protected alerts and other profiles are skipped. A schedule never changes system quiet settings.")
            Hint("Android may delay catch-ups during battery saving. Quiet hours are still checked at the time an alert arrives.")
        }
    }
}

internal fun Modifier.editChoice(click: () -> Unit) = clickable(role = Role.Button, onClick = click)

@Composable
internal fun AccessibleSwitch(name: String, value: Boolean, change: (Boolean) -> Unit) {
    Switch(value, change, modifier = Modifier.semantics { contentDescription = name })
}
