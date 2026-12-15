package com.doview.androidmods.screentime

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.doview.androidmods.core.INSTAGRAM_PACKAGE
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.platform.ModsAccessibilityService
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.open
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun ScreenTimeScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    val limits = config.screenTimeMinutes
    var connected by remember { mutableStateOf(false) }
    var usage by remember { mutableStateOf(emptyMap<String, Long>()) }
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        connected = ModsAccessibilityService.isConnected()
        usage = context.dailyUsage()
        refresh++
        onPauseOrDispose {}
    }
    val apps by produceState(emptyMap<String, String>(), refresh) {
        value = withContext(Dispatchers.IO) {
            val pm = context.packageManager
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                .distinctBy { it.activityInfo.packageName }
                .filter { context.canLimit(it.activityInfo.packageName) }
                .associate { it.activityInfo.packageName to it.loadLabel(pm).toString() }
                .plus(INSTAGRAM_PACKAGE to "Instagram").entries.sortedBy { it.value.lowercase() }
                .associate { it.toPair() }
        }
    }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    LazyColumn(contentPadding = PaddingValues(vertical = 8.dp)) {
        item {
            Toggle("Enable screen time", config.screenTimeEnabled) { enabled ->
                edit { it.copy(screenTimeEnabled = enabled) }
            }
            Text("Only time in the focused app counts. When time runs out, you’ll go Home each time you open it until local midnight.",
                Modifier.padding(16.dp))
            if (!connected) LinkRow("Enable Accessibility", "Required to count time and return Home") {
                context.open(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            }
            Text("Daily limits", Modifier.padding(16.dp), style = MaterialTheme.typography.titleMedium)
        }
        items(limits.keys.toList(), key = { it }) { pkg ->
            val used = (usage[pkg] ?: 0L) / 60_000
            LinkRow(apps[pkg] ?: pkg, "$used of ${limits[pkg]} min used today") { selected = pkg }
        }
        if (limits.size < 100) {
            item {
                Text("Add an app", Modifier.padding(16.dp), style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    singleLine = true, label = { Text("Search apps") })
            }
            items(apps.keys.filter { it !in limits && apps.getValue(it).contains(query, true) }, key = { it }) { pkg ->
                LinkRow(apps.getValue(pkg), pkg) { selected = pkg }
            }
        }
    }
    selected?.let { pkg ->
        var input by rememberSaveable(pkg) { mutableStateOf((limits[pkg] ?: 20).toString()) }
        val minutes = input.toIntOrNull() ?: 0
        AlertDialog(
            onDismissRequest = { selected = null },
            title = { Text(apps[pkg] ?: pkg) },
            text = {
                Column {
                    OutlinedTextField(input, { input = it }, label = { Text("Minutes per day") },
                        singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        isError = minutes !in 1..1440, supportingText = { Text("Enter 1 to 1,440 minutes") })
                    if (pkg in limits) TextButton(onClick = {
                        edit { it.copy(screenTimeMinutes = it.screenTimeMinutes - pkg) }
                        selected = null
                    }) { Text("Remove limit") }
                }
            },
            confirmButton = {
                TextButton(enabled = minutes in 1..1440, onClick = {
                    edit { it.copy(screenTimeMinutes = it.screenTimeMinutes + (pkg to minutes)) }
                    selected = null
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { selected = null }) { Text("Cancel") } },
        )
    }
}
