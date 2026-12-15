package com.doview.androidmods.device

import android.Manifest
import android.app.AlarmManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.mods
import com.doview.androidmods.ui.Toggle
import com.doview.androidmods.ui.notice

@Composable
internal fun FlashlightScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    val app = context.mods
    val status by app.flashlight.status.collectAsStateWithLifecycle()
    val seconds = config.flashlightSeconds
    var draft by rememberSaveable(seconds) { mutableStateOf(seconds.toString()) }
    var exact by remember { mutableStateOf(alarmsAllowExact(context.getSystemService(AlarmManager::class.java))) }
    var camera by remember { mutableStateOf(context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        camera = granted
        if (granted && config.flashlightEnabled) app.flashlight.update(seconds)
    }
    LifecycleResumeEffect(config.flashlightEnabled, seconds) {
        exact = alarmsAllowExact(context.getSystemService(AlarmManager::class.java))
        camera = context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (config.flashlightEnabled) app.flashlight.update(seconds, reschedule = true)
        onPauseOrDispose { }
    }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Toggle("Flashlight auto-off", config.flashlightEnabled) { value -> edit { it.setEnabled(ModId.FLASHLIGHT, value) } }
        Text("Turn off the rear flashlight after a timeout. Use the Galaxy’s usual flashlight switch.")
        if (config.flashlightEnabled) Text(status, style = MaterialTheme.typography.titleSmall)
        OutlinedTextField(draft, { draft = it.filter(Char::isDigit).take(4) }, label = { Text("Seconds") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true,
            supportingText = { Text("5–3,600 seconds") })
        val requested = draft.toIntOrNull()?.takeIf { it in ModsConfig.FLASHLIGHT_RANGE }
        TextButton(enabled = requested != null && requested != seconds, onClick = {
            requested?.let { seconds -> edit { it.copy(flashlightSeconds = seconds) } }
        }) { Text("Save timeout") }
        if (!camera) OutlinedButton(onClick = { permission.launch(Manifest.permission.CAMERA) }) { Text("Allow camera access") }
        if (!exact && Build.VERSION.SDK_INT >= 31) {
            Text("Android may delay the timeout while the phone is asleep.")
            TextButton(onClick = {
                runCatching { context.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.fromParts("package", context.packageName, null))) }
                    .onFailure { context.notice("Open Alarms & reminders in Android settings.") }
            }) { Text("Allow precise timeout") }
        }
    }
}

@Composable
internal fun HeadphonesScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    val runtime = context.mods.headphones
    val status by runtime.status.collectAsStateWithLifecycle()
    val nearby = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { runtime.routeChanged() }
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (Build.VERSION.SDK_INT < 33) {
            Text("Headphones-only media requires Android 13 or later.")
            return@Column
        }
        Toggle("Headphones-only media", config.headphonesEnabled) { value -> edit { it.setEnabled(ModId.HEADPHONES, value) } }
        Text("Mute media when headphones disconnect and audio switches to the phone speaker.")
        if (config.headphonesEnabled) {
            Text(status, style = MaterialTheme.typography.titleSmall)
            OutlinedButton(onClick = runtime::allowSpeaker) { Text("Allow speaker for 15 minutes") }
            if (context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                TextButton(onClick = { nearby.launch(Manifest.permission.BLUETOOTH_CONNECT) }) { Text("Identify classic Bluetooth headphones") }
            }
        }
    }
}
