package com.doview.androidmods.bus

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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.FilterChip
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun BusReminderScreen(enabled: Boolean, setEnabled: (Boolean) -> Unit) {
    val context = LocalContext.current
    val keyboard = LocalSoftwareKeyboardController.current
    val scope = rememberCoroutineScope()
    val favorites = remember { SavedBusStops(context) }
    var saved by remember { mutableStateOf(favorites.load()) }
    val active by BusReminderService.status.collectAsStateWithLifecycle()
    var search by rememberSaveable { mutableStateOf("") }
    var matches by remember { mutableStateOf<List<BusStop>>(emptyList()) }
    var selected by remember { mutableStateOf<BusStop?>(null) }
    var name by rememberSaveable { mutableStateOf("") }
    var reminder by rememberSaveable { mutableStateOf("") }
    var radius by rememberSaveable { mutableIntStateOf(500) }
    var looking by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var needed by remember { mutableStateOf<String?>(null) }

    val locationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        notice = if (BusReminderService.hasPreciseLocation(context)) "Location is ready. Start the reminder when you’re on your way."
            else "Choose precise location while using Android Mods to watch for your stop."
        if (BusReminderService.hasPreciseLocation(context)) needed = null
    }
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notice = if (granted) "Notifications are ready. Start the reminder when you’re on your way."
            else "Allow arrival notifications to hear the alarm."
        if (granted) needed = null
    }

    fun select(stop: BusStop) {
        selected = stop
        name = stop.name
        notice = null
    }

    fun allowAlarm(): Boolean {
        if (BusArrivalAlarm.available(context)) return true
        needed = "notifications"
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else notice = "Turn on the Bus arrival alarm notification channel."
        return false
    }

    fun begin() {
        val stop = selected?.copy(name = name.trim().ifBlank { selected?.name.orEmpty() }) ?: return
        keyboard?.hide()
        if (!BusReminderService.hasPreciseLocation(context)) {
            needed = "location"
            locationPermission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            return
        }
        if (!allowAlarm()) return
        needed = null
        notice = null
        try {
            BusReminderService.start(context, BusTrip(stop, radius, reminder.trim()))
        } catch (_: RuntimeException) {
            notice = "Android could not start the reminder. Try again with this screen open."
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            ListItem(headlineContent = { Text("Bus reminders") }, trailingContent = {
                Switch(checked = enabled, onCheckedChange = {
                    if (!it) BusReminderService.stop(context)
                    setEnabled(it)
                })
            })
        }
        if (!enabled) return@LazyColumn
        if (active is BusReminderStatus.Tracking) {
            item {
                val tracking = active as BusReminderStatus.Tracking
                ElevatedCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(tracking.trip.stop.name, style = MaterialTheme.typography.titleLarge)
                        Text(tracking.metersFromStop?.let { "$it m from your stop" } ?: "Waiting for an accurate location")
                        Text("Alert within " + tracking.trip.radius + " m")
                        Button(onClick = { BusReminderService.stop(context) }) { Text("Stop trip") }
                    }
                }
            }
            return@LazyColumn
        }
        if (active is BusReminderStatus.Ended) item { Text((active as BusReminderStatus.Ended).message) }
        item {
            TextButton(onClick = {
                if (allowAlarm()) {
                    needed = null
                    notice = if (BusArrivalAlarm.test(context)) null else "Could not post the test alarm."
                }
            }) { Text("Test alarm") }
        }
        item {
            Text("Choose your stop", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(search, { search = it.take(500) }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("Stop name, address, or coordinates") })
            Row {
                Button(onClick = {
                    keyboard?.hide()
                    val query = search.trim()
                    val coordinates = coordinatesFromStopInput(query)
                    matches = emptyList()
                    notice = null
                    if (coordinates != null) {
                        select(BusStop("Bus stop", coordinates))
                    } else {
                        looking = true
                        scope.launch {
                            try {
                                matches = findBusStops(context, query)
                                if (matches.isEmpty()) notice = "No stop found. Try the street and city, or paste latitude, longitude."
                            } catch (failure: CancellationException) {
                                throw failure
                            } catch (_: Exception) {
                                notice = "Address lookup is unavailable. Paste latitude, longitude to choose the stop."
                            } finally {
                                looking = false
                            }
                        }
                    }
                }, enabled = search.isNotBlank() && !looking) { Text("Find stop") }
                if (looking) CircularProgressIndicator(Modifier.padding(12.dp))
            }
        }
        items(matches, key = { "match-" + it.coordinates.toString() }) { match ->
            ListItem(headlineContent = { Text(match.name) }, trailingContent = {
                TextButton(onClick = { select(match) }) { Text("Use stop") }
            })
        }
        if (selected != null) item {
            val stop = checkNotNull(selected)
            ElevatedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(name, { name = it.take(150) }, Modifier.fillMaxWidth(),
                        label = { Text("Stop name") }, singleLine = true)
                    Text(stop.coordinates.latitude.toString() + ", " + stop.coordinates.longitude)
                    Text("Alert this far before the stop", style = MaterialTheme.typography.labelLarge)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (distance in listOf(250, 500, 800)) FilterChip(radius == distance, { radius = distance }, {
                            Text("$distance m")
                        })
                    }
                    OutlinedTextField(reminder, { reminder = it.take(240) }, Modifier.fillMaxWidth(),
                        label = { Text("Remember to bring (optional)") })
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = ::begin) { Text("Start reminder") }
                        TextButton(onClick = {
                            saved = (listOf(stop.copy(name = name.trim().ifBlank { stop.name })) + saved)
                                .distinctBy(BusStop::coordinates).take(25)
                            favorites.save(saved)
                            notice = "Saved stop"
                        }) { Text("Save stop") }
                    }
                    Text("Location is checked only during an active trip.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        notice?.let { message -> item { Text(message) } }
        needed?.let { requirement -> item {
            TextButton(onClick = {
                val settings = if (requirement == "location") {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                } else Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, BusArrivalAlarm.CHANNEL)
                context.startActivity(settings)
            }) { Text(if (requirement == "location") "Open app permissions" else "Open arrival notification settings") }
        } }
        if (saved.isNotEmpty()) {
            item { Text("Saved stops", style = MaterialTheme.typography.titleMedium) }
            items(saved, key = { "saved-" + it.coordinates.toString() }) { stop ->
                ListItem(headlineContent = { Text(stop.name) }, trailingContent = {
                    Row {
                        TextButton(onClick = { select(stop) }) { Text("Use stop") }
                        TextButton(onClick = {
                            saved = saved - stop
                            favorites.save(saved)
                        }) { Text("Remove") }
                    }
                })
            }
        }
    }
}
