package com.doview.androidmods.tailscale

import android.app.AlarmManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle

@Composable
internal fun TailScreen(settings: TailSettings, edit: ((TailSettings) -> TailSettings) -> Unit) {
    val context = LocalContext.current
    val runtime = context.mods.tailTimers
    val status by runtime.status.collectAsStateWithLifecycle()
    val timers = status.timers
    var notifications by remember { mutableStateOf(false) }
    var exact by remember { mutableStateOf(false) }
    var lan by remember { mutableStateOf<Boolean?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        notifications = TailNotifications(context).allowed()
        runtime.submit(TailCommand())
    }
    LifecycleResumeEffect(Unit) {
        notifications = TailNotifications(context).allowed()
        exact = Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
        runtime.submit(TailCommand())
        onPauseOrDispose {}
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Toggle("Tailscale timers", settings.enabled) { enabled ->
            edit { it.copy(enabled = enabled) }
            if (enabled && !notifications && Build.VERSION.SDK_INT >= 33)
                permission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
        Text("Take a break from Tailscale or limit how long you use an exit node. Turning timers off cancels both schedules.")
        context.packageManager.getLaunchIntentForPackage(TAIL_PACKAGE)?.let { intent ->
            LinkRow("Open Tailscale") { context.startActivity(intent) }
        }
        if (!settings.enabled) return@Column
        if (!notifications) LinkRow("Allow silent notifications", "Required for automatic reconnect and timer controls.") {
            context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
        }
        if (!exact && Build.VERSION.SDK_INT >= 31) {
            val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}"))
            LinkRow("Alarms and reminders", "Android may delay timers without this access.") {
                if (intent.resolveActivity(context.packageManager) != null) context.startActivity(intent)
            }
        }
        HorizontalDivider()
        Toggle("Automatic reconnect", settings.reconnect) { on -> edit { it.copy(reconnect = on) } }
        LinkRow("Default delay", duration(settings.minutes)) {
            context.pickDelay("Reconnect after disconnect") { minutes -> edit { it.copy(minutes = minutes) } }
        }
        Text("Timing starts when Mods detects a disconnect. Android always-on VPN may reconnect earlier. Keep off pauses recovery until you reconnect manually.")
        Text(when (status.vpn) {
            VpnState.UNAVAILABLE -> "Tailscale automation unavailable. Check the installed app."
            VpnState.CONNECTED -> "Tailscale network detected"
            VpnState.DOWN -> "VPN disconnected"
            VpnState.OTHER -> "Another or unknown VPN is active. Reconnect blocked."
        })
        if (settings.reconnect && status.vpn != VpnState.CONNECTED) {
            Text(when {
                timers.paused -> "Recovery paused indefinitely"
                timers.attempted -> "Reconnect requested. Check Tailscale if still offline."
                timers.reconnectAt > System.currentTimeMillis() -> "Reconnect at ${context.dueTime(timers.reconnectAt)}"
                else -> "Waiting for internet, notifications and an available VPN slot"
            })
            Row {
                TextButton(onClick = {
                    context.pickDelay("Reconnect in") {
                        runtime.submit(TailCommand(TailAction.DEFER, it, timers.revision))
                    }
                }) { Text(if (timers.paused) "Resume in…" else "Defer") }
                if (!timers.paused) TextButton(onClick = {
                    runtime.submit(TailCommand(TailAction.PAUSE, token = timers.revision))
                }) { Text("Keep off") }
                if (status.vpn == VpnState.DOWN && notifications) TextButton(onClick = {
                    runtime.submit(TailCommand(TailAction.CONNECT, token = timers.revision))
                }) { Text("Connect") }
            }
        }
        HorizontalDivider()
        Text("Exit node timer", style = MaterialTheme.typography.titleMedium)
        Text("Select an exit node in Tailscale first. The timer clears whichever node is selected at expiry and sets local network access. The VPN stays on. Cancel before switching nodes.")
        if (timers.exitAt == 0L) {
            if (status.exitMessage.isNotBlank()) Text(status.exitMessage)
            Text("Local network access after removal")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(lan == true, { lan = true }, { Text("Allow") })
                FilterChip(lan == false, { lan = false }, { Text("Block") })
            }
            Button(enabled = lan != null && notifications && status.vpn != VpnState.UNAVAILABLE, onClick = {
                context.pickDelay("Stop using exit node in") {
                    runtime.submit(TailCommand(TailAction.ARM, it, lan = lan == true))
                }
            }) { Text("Start timer") }
        } else {
            Text("Stop at ${context.dueTime(timers.exitAt)} · LAN ${if (timers.lan) "allowed" else "blocked"}")
            Row {
                TextButton(onClick = {
                    context.pickDelay("Extend timer by") {
                        runtime.submit(TailCommand(TailAction.EXTEND, it, timers.exitRevision))
                    }
                }) { Text("Extend") }
                TextButton(onClick = {
                    runtime.submit(TailCommand(TailAction.CANCEL, token = timers.exitRevision))
                }) { Text("Cancel timer") }
                TextButton(onClick = {
                    runtime.submit(TailCommand(TailAction.CLEAR, token = timers.exitRevision))
                }) { Text("Stop now") }
            }
        }
    }
}
