package com.doview.androidmods.notifications

import android.app.StatusBarManager
import android.content.ComponentName
import android.graphics.drawable.Icon
import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.*
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.notice
import dev.patrickgold.florisboard.R
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID

private fun dayName(day: Int) = DayOfWeek.of(day).getDisplayName(TextStyle.SHORT, Locale.getDefault())

internal fun QuietWindow.description(): String {
    val whenDays = when (days) {
        (1..7).toSet() -> "Every day"
        (1..5).toSet() -> "Weekdays"
        else -> days.sorted().joinToString(", ") { dayName(it) }
    }
    return whenDays + " · " + clockTime(start) + " – " + clockTime(end) + if (end < start) " next day" else ""
}

@Composable
internal fun TimeWindowEditor(window: QuietWindow, change: (QuietWindow) -> Unit) {
    val context = LocalContext.current
    Heading("Starts on")
    ActionRow {
        for (day in 1..7) {
            val selected = day in window.days
            FilterChip(selected, {
                change(window.copy(days = if (selected) window.days - day else window.days + day))
            }, { Text(dayName(day)) })
        }
    }
    ActionRow {
        OutlinedButton({ context.pickTime(window.start) { change(window.copy(start = it)) } }) {
            Text("From " + clockTime(window.start))
        }
        OutlinedButton({ context.pickTime(window.end) { change(window.copy(end = it)) } }) {
            Text("Until " + clockTime(window.end))
        }
    }
    Hint(when {
        window.days.isEmpty() -> "Choose at least one day"
        window.start == window.end -> "Choose different start and end times"
        else -> window.description()
    })
}

@Composable
internal fun SchedulesPage(ui: NoticeUi) {
    val context = LocalContext.current
    val daily = ui.settings.dailyMinute
    val focus = ui.local.focusUntil > ui.now
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading("Quiet times")
            Hint("Hold new alerts until the last overlapping quiet time ends. Use Android Modes to prevent sound before delivery.")
            LinkRow("Add quiet time") { ui.go("schedule:") }
        }
        items(ui.settings.schedules, key = { it.id }) { slot ->
            ListItem(headlineContent = { Text(slot.name) }, supportingContent = {
                Text(slot.window.description() + "\n" +
                    (if (slot.onlyApps.isEmpty()) "All apps" else slot.onlyApps.size.toString() + " apps") +
                    (if (slot.exceptions.isEmpty()) "" else " · " + slot.exceptions.size + " exceptions") +
                    (if (slot.catchUp) " · Catch-up" else " · Silence"))
            }, modifier = Modifier.editChoice { ui.go("schedule:" + slot.id) }, trailingContent = {
                AccessibleSwitch(slot.name, slot.enabled) { enabled ->
                    ui.edit { settings -> settings.copy(schedules = settings.schedules.map {
                        if (it.id == slot.id) it.copy(enabled = enabled) else it
                    }) }
                }
            })
        }
        item {
            Heading("Focus session")
            Hint("Set the duration for the Overview button and the Quiet focus tile.")
            ActionRow {
                listOf(15, 30, 60, 90, 120).forEach { time ->
                    FilterChip(ui.local.focusMinutes == time, { ui.runtime.change { it.copy(focusMinutes = time) } },
                        { Text("$time min") })
                }
            }
            ActionRow {
                FilledTonalButton(onClick = { ui.runtime.toggleFocus() }, enabled = ui.ready) {
                    Text(if (focus) "End focus" else "Start focus")
                }
                if (Build.VERSION.SDK_INT >= 33) OutlinedButton(onClick = {
                    runCatching {
                        context.getSystemService(StatusBarManager::class.java).requestAddTileService(
                            ComponentName(context, NoticeFocusTile::class.java), "Quiet focus",
                            Icon.createWithResource(context, R.drawable.mods_icon_notifications), context.mainExecutor,
                        ) { status ->
                            if (status == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED)
                                context.notice("Quiet focus is already in Quick Settings")
                        }
                    }.onFailure { context.notice("Add Quiet focus from Quick Settings") }
                }) { Text("Add tile") }
            }
            if (Build.VERSION.SDK_INT < 33) Hint("Edit Quick Settings and add Quiet focus.")
            Heading("Daily catch-up")
            Toggle("Include all new alerts each day", daily != null) { on ->
                ui.edit { it.copy(dailyMinute = if (on) 18 * 60 else null) }
            }
            if (daily != null) LinkRow("Time", clockTime(daily)) {
                context.pickTime(daily) { minute -> ui.edit { it.copy(dailyMinute = minute) } }
            }
            Hint("A daily catch-up waits for quiet hours to end for held alerts. Catch up now includes them immediately. Both skip dismissed alerts and those already in a catch-up.")
            Toggle("Notify when a catch-up is ready", ui.local.notify) { enabled ->
                ui.runtime.change { it.copy(notify = enabled) }
            }
            if (ui.local.notify) LinkRow("Catch-up notification settings", "Check posting permission and sound in Android") {
                if (context.getSystemService(android.app.NotificationManager::class.java).getNotificationChannel(CATCH_UP_CHANNEL) != null)
                    context.notificationOptions(context.packageName, CATCH_UP_CHANNEL)
                else context.notificationOptions(context.packageName)
            }
            if (!context.exactAllowed()) Hint("Exact alarms are off. Android may delay reminders and catch-ups.")
            LinkRow("Guide to reliable silence") { ui.go("quiet") }
        }
    }
}

@Composable
internal fun ScheduleEditor(ui: NoticeUi, id: String) {
    val current = ui.settings.schedules.find { it.id == id }
    var draft by remember { mutableStateOf(current ?: QuietSchedule(UUID.randomUUID().toString(), "", QuietWindow(), true)) }
    var picking by remember { mutableStateOf<String?>(null) }
    if (picking != null) {
        val exceptions = picking == "Exceptions"
        AppPicker(ui, picking!!, if (exceptions) draft.exceptions else draft.onlyApps,
            dismiss = { picking = null }) { apps ->
            draft = if (exceptions) draft.copy(exceptions = apps) else draft.copy(onlyApps = apps)
            picking = null
        }
    }
    val valid = draft.name.isNotBlank() && draft.window.days.isNotEmpty() && draft.window.start != draft.window.end &&
        (current != null || ui.settings.schedules.size < 64)
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Heading(if (current != null) "Edit quiet time" else "New quiet time")
            Field(draft.name, "Name") { draft = draft.copy(name = it.take(80)) }
            Toggle("Enabled", draft.enabled) { draft = draft.copy(enabled = it) }
            TimeWindowEditor(draft.window) { draft = draft.copy(window = it) }
            Heading("Apps")
            LinkRow("Apply to", draft.onlyApps.size.takeIf { it != 0 }?.let { "$it selected" } ?: "All apps") {
                picking = "Choose apps"
            }
            LinkRow("Exceptions", draft.exceptions.size.toString() + " always pass this schedule") { picking = "Exceptions" }
            Hint("Leave the selection empty to include every app. Exceptions take priority for this schedule.")
            Toggle("Catch up when quiet time ends", draft.catchUp) { draft = draft.copy(catchUp = it) }
            if (!draft.catchUp) Hint("Request removal and save history without a catch-up at the end.")
            ActionRow {
                Button(enabled = valid, onClick = {
                    val saved = draft.copy(name = draft.name.trim())
                    ui.edit { settings -> settings.copy(schedules = if (current == null) settings.schedules + saved
                        else settings.schedules.map { if (it.id == id) saved else it }) }
                    ui.back()
                }) { Text("Save") }
                OutlinedButton(onClick = ui.back) { Text("Cancel") }
                if (current != null) TextButton(onClick = {
                    ui.edit { settings -> settings.copy(schedules = settings.schedules.filterNot { it.id == id }) }
                    ui.back()
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
}
