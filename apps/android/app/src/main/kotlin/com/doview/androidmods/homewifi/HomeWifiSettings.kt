package com.doview.androidmods.homewifi

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.ui.Toggle

@Composable
internal fun HomeWifiSettings(
    enabled: Boolean,
    ssid: String,
    setEnabled: (Boolean) -> Unit,
    saveSsid: (String) -> Unit,
) {
    if (Build.VERSION.SDK_INT < 31) {
        Text("Home Wi-Fi Handoff requires Android 12 or later.")
        return
    }
    val context = LocalContext.current
    if (context.homeWifiEndpoint() == null) {
        Text("This build has no laptop configured for Home Wi-Fi Handoff.")
        return
    }
    var draftSsid by remember(ssid) { mutableStateOf(ssid) }
    var precise by remember {
        mutableStateOf(context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
    }
    var locationReady by remember { mutableStateOf(context.canReadHomeWifi()) }
    var backgroundLocation by remember { mutableStateOf(context.hasHomeWifiBackgroundLocation()) }
    val status by HomeWifiService.status.collectAsStateWithLifecycle()
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        precise = it[Manifest.permission.ACCESS_FINE_LOCATION] == true
        locationReady = context.canReadHomeWifi()
        context.startHomeWifiIfReady()
    }
    LifecycleResumeEffect(context) {
        precise = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        locationReady = context.canReadHomeWifi()
        backgroundLocation = context.hasHomeWifiBackgroundLocation()
        onPauseOrDispose { }
    }
    fun openPermissions() {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
    }

    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Toggle("Home Wi-Fi Handoff", enabled, setEnabled)
        if (!enabled) return@Column
        OutlinedTextField(
            value = draftSsid,
            onValueChange = { if (it.encodeToByteArray().size <= 32) draftSsid = it },
            label = { Text("Home Wi-Fi name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedButton(
            enabled = draftSsid.isNotBlank() && draftSsid != ssid,
            onClick = { saveSsid(draftSsid) },
        ) { Text("Save Wi-Fi name") }
        if (!precise) {
            Text("Allow Precise Location so Android Mods can read the Wi-Fi name.")
            OutlinedButton(onClick = {
                permissions.launch(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION))
            }) { Text("Allow precise location") }
            OutlinedButton(onClick = ::openPermissions) { Text("Open app permissions") }
        } else if (!locationReady) {
            Text("Turn on Android Location to read the Wi-Fi name.")
            OutlinedButton(onClick = { context.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }) {
                Text("Open Location settings")
            }
        }
        if (precise && !backgroundLocation) {
            val option = context.packageManager.backgroundPermissionOptionLabel
            Text("Choose Permissions, Location, then $option to resume watching after an update or restart.")
            OutlinedButton(onClick = ::openPermissions) { Text("Open app permissions") }
        }
        Text(if (ssid.isBlank()) "Save your home Wi-Fi name to start watching." else status)
    }
}
