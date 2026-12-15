package com.doview.androidmods.remotesend

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.ui.Toggle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun HomeSettings(enabled: Boolean, shortcut: Boolean, manage: () -> Unit) {
    val context = LocalContext.current
    val store = remember(context) { RemoteStore(context) }
    val scope = rememberCoroutineScope()
    var peers by remember { mutableStateOf<List<Device>>(emptyList()) }
    var pending by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(store) {
        runCatching { withContext(Dispatchers.IO) { store.devices() } }
            .onSuccess { peers = it }
            .onFailure { error = "Could not load paired devices." }
        pending = false
    }
    fun save(previous: Device, updated: Device) {
        if (pending) return
        pending = true
        error = null
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    store.update { current ->
                        check(previous in current)
                        current.map {
                            when {
                                it == previous -> updated
                                updated.phoneRdp -> it.copy(phoneRdp = false)
                                else -> it
                            }
                        }
                    }
                    store.devices()
                }
            }.onSuccess { peers = it }
                .onFailure { error = "Could not update devices. Reopen Home dictation and try again." }
            pending = false
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("On unlocked Home, tap Volume Down to start and again to finish. Follow the last PC you used. After 10 minutes of inactivity, use phone search.")
        if (!enabled) Text("Turn on Remote Send to use Home dictation.")
        if (!shortcut) Text("Enable Dictation and its Volume Down shortcut in the Dictation mod.")
        Text("Approve this phone under Remote Send on each PC. Include only reachable PCs with paste access.")
        TextButton(onClick = manage, enabled = !pending) { Text("Manage devices") }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (pending) LinearProgressIndicator(Modifier.fillMaxWidth())
        for (pc in peers) {
            HorizontalDivider()
            Text(pc.name, style = MaterialTheme.typography.titleMedium)
            if (!pc.canSend(RemoteAction.PASTE)) {
                Text("Paste permission required")
                continue
            }
            Toggle("Follow this PC from Home", pc.followHome) { save(pc, pc.copy(followHome = it)) }
            Toggle("Windows App on this phone", pc.phoneRdp) { save(pc, pc.copy(phoneRdp = it)) }
            if (pc.phoneRdp) Text("Use Volume Down inside a live RDP session. Set the phone client name in Windows Desktop Mods. Only one PC can be bound. Tap the PC name on the dock to switch to the RDP keyboard for one recording. If the PC is offline, dictation tries the open keyboard without pressing Enter.")
            if (pc.followHome) {
                Text("When Remmina is focused", style = MaterialTheme.typography.titleSmall)
                val targets = peers.filter { it.pairId != pc.pairId && it.followHome && it.canSend(RemoteAction.PASTE) }
                Choice("Keep on phone", pc.workTarget == null) { save(pc, pc.copy(workTarget = null)) }
                if (pc.workTarget != null && targets.none { it.pairId == pc.workTarget }) {
                    Text("The configured PC is unavailable. Dictation will stay on the phone.")
                }
                targets.forEach { work ->
                    Choice(work.name, pc.workTarget == work.pairId) { save(pc, pc.copy(workTarget = work.pairId)) }
                }
            }
        }
    }
}
