package com.doview.androidmods.bluetooth

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PersistableBundle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.ui.Toggle
import kotlinx.coroutines.launch

@Composable
internal fun HandoffSettings(enabled: Boolean, setEnabled: (Boolean) -> Unit) {
    if (Build.VERSION.SDK_INT < 31) {
        Text("Bluetooth audio handoff requires Android 12 or later.")
        return
    }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember { context.handoffPrefs() }
    val status by HandoffService.status.collectAsStateWithLifecycle()
    var probe by remember { mutableStateOf<String?>(null) }
    var video by remember { mutableStateOf(prefs.getBoolean(VIDEO_EARPHONES, false)) }
    var fallback by remember { mutableStateOf(prefs.getBoolean("allow-pause", false)) }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {}
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Toggle("Bluetooth audio handoff", enabled, setEnabled)
        Text(status)
        if (enabled) {
            Text("Tailnet port $HANDOFF_PORT")
            OutlinedButton(onClick = {
                permissions.launch(arrayOf(Manifest.permission.BLUETOOTH_CONNECT, HandoffBridge.PERMISSION))
            }) { Text("Allow Bluetooth and Termux access") }
            OutlinedButton(onClick = {
                scope.launch {
                    probe = if (HandoffBridge.run(context, "probe") == "privileged")
                        "Shell reports Bluetooth control permissions" else "Bluetooth shell bridge unavailable"
                }
            }) { Text("Check privileged bridge") }
            probe?.let { Text(it) }
            Toggle("Let video playback on my computer take my earphones", video) {
                video = it
                prefs.edit().putBoolean(VIDEO_EARPHONES, it).apply()
            }
            Text("Shares the most recently connected pair still available for media with your paired computer. Skips calls, recording and phone playback. Never pauses Bluetooth.")
            Toggle("Allow 30-second radio pause when targeted release is unavailable", fallback) {
                fallback = it
                prefs.edit().putBoolean("allow-pause", it).apply()
            }
            Button(onClick = {
                if (context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED ||
                    context.checkSelfPermission(HandoffBridge.PERMISSION) != PackageManager.PERMISSION_GRANTED) {
                    probe = "Allow Bluetooth and Termux access first"
                    return@Button
                }
                if (!prefs.contains("token")) prefs.edit().putString("token", newHandoffToken()).commit()
                runCatching { ContextCompat.startForegroundService(context, Intent(context, HandoffService::class.java)) }
                    .onFailure { probe = "Android could not start the listener. Check Nearby devices permission." }
            }) { Text("Start listener") }
            OutlinedButton(enabled = prefs.contains("token") || status.startsWith("Listening"), onClick = {
                val token = prefs.getString("token", null) ?: return@OutlinedButton
                val clip = ClipData.newPlainText("Bluetooth handoff token", token)
                clip.description.extras = PersistableBundle().apply {
                    putBoolean("android.content.extra.IS_SENSITIVE", true)
                }
                context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            }) { Text("Copy private pairing token") }
        }
    }
}
