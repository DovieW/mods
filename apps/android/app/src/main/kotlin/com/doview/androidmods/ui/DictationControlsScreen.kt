package com.doview.androidmods.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.PopupStyle
import com.doview.androidmods.platform.ModsAccessibilityService
import com.doview.androidmods.quickactions.VoiceNoteActivity
import dev.patrickgold.florisboard.dictate.overlay.ForegroundMediaAccess
import kotlin.math.roundToInt

internal const val DICTATION_CONTROLS = "dictation-controls"

internal enum class DictationControlPage(val route: String, val title: String, val summary: String) {
    SHORTCUTS("dictation-shortcuts", "Shortcuts", "Volume Down, media, and calls"),
    POPUP("dictation-popup", "Popup and images", "Design, size, and image history"),
    INSERTION("dictation-insertion", "Text insertion", "Keyboard, Auto Send, and clipboard"),
    PERMISSIONS("dictation-permissions", "Permissions", "Accessibility, microphone, and photos"),
}

internal typealias DictationEditor = ((DictationSettings) -> DictationSettings) -> Unit

@Composable
internal fun DictationOverview(settings: DictationSettings, edit: DictationEditor, navigate: (String?) -> Unit) {
    val context = LocalContext.current
    val transcription = when {
        settings.liveTranscription -> "Live with file fallback"
        settings.fileModelId == DictationSettings.GPT_FILE_MODEL -> "GPT-Transcribe"
        settings.fileModelId == DictationSettings.GROQ_FILE_MODEL -> "Groq Whisper Large V3 Turbo"
        else -> settings.savedFileModels.find { it.id == settings.fileModelId }?.model ?: "File models and providers"
    }
    val shortcut = when {
        !settings.volumeEnabled -> "Volume shortcut off"
        settings.singleTap -> "Volume Down tap"
        else -> "Volume Down hold"
    }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Toggle("Dictation enabled", settings.enabled) { value -> edit { it.copy(enabled = value) } }
        LinkRow("Models & providers", transcription) { navigate("provider") }
        LinkRow("Prompts", "Reusable cleanup and per-app assignments") { navigate("dictation-prompts") }
        LinkRow("Transcribe file", "Choose an audio file or saved voice note") {
            context.startActivity(Intent(context, VoiceNoteActivity::class.java))
        }
        LinkRow("Controls", "$shortcut · ${settings.popupStyle.title} popup") { navigate(DICTATION_CONTROLS) }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        LinkRow("Dictation history", "Transcripts and recordings") { navigate("history") }
        LinkRow("Evals", "Compare models") { navigate("dictation-evals") }
    }
}

@Composable
internal fun DictationControls(navigate: (String?) -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        DictationControlPage.entries.forEach { page ->
            LinkRow(page.title, page.summary) { navigate(page.route) }
        }
        LinkRow("Per-app rules", "Volume behavior and Auto Send") { navigate("rules") }
    }
}

@Composable
internal fun DictationControlSettings(page: DictationControlPage, settings: DictationSettings, edit: DictationEditor, openImageSettings: () -> Unit) {
    when (page) {
        DictationControlPage.SHORTCUTS -> LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
            item { Toggle("Volume Down shortcut", settings.volumeEnabled) { value -> edit { it.copy(volumeEnabled = value) } } }
            item { Toggle("Single press", settings.singleTap) { value -> edit { it.copy(singleTap = value) } } }
            item { Toggle("Use Volume Down normally during calls", settings.preserveCallVolume) { value -> edit { it.copy(preserveCallVolume = value) } } }
            item { Toggle("Adjust volume during foreground playback on a short press", settings.foregroundMedia) { value -> edit { it.copy(foregroundMedia = value) } } }
            item { Toggle("Only selected apps", settings.selectedOnly) { value -> edit { it.copy(selectedOnly = value) } } }
            item { Toggle("Start dictation from the launcher icon", settings.launchShortcut) { value -> edit { it.copy(launchShortcut = value) } } }
        }
        DictationControlPage.POPUP -> PopupControls(settings, edit, openImageSettings)
        DictationControlPage.INSERTION -> LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
            item { Toggle("Minimize the keyboard when dictation starts", settings.minimizeKeyboard) { value -> edit { it.copy(minimizeKeyboard = value) } } }
            item { Toggle("Auto Send", settings.autoSend) { value -> edit { it.copy(autoSend = value) } } }
            item {
                NumberSetting("Auto Send override in seconds (0 resets on close)", settings.autoSendSeconds, DictationSettings.AUTO_SEND_SECONDS_RANGE) { value ->
                    edit { it.copy(autoSendSeconds = value) }
                }
            }
            item { Toggle("Always copy the transcript", settings.alwaysCopy) { value -> edit { it.copy(alwaysCopy = value) } } }
        }
        DictationControlPage.PERMISSIONS -> DictationPermissions()
    }
}

@Composable
private fun DictationPermissions() {
    val context = LocalContext.current
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val imagesPermission = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES
        else Manifest.permission.READ_EXTERNAL_STORAGE
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        LinkRow("Accessibility", if (ModsAccessibilityService.isConnected()) "Connected" else "Allow shortcuts and text insertion") {
            context.open(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        }
        LinkRow("Microphone permission") { request.launch(Manifest.permission.RECORD_AUDIO) }
        LinkRow("Camera permission for photo paste") { request.launch(Manifest.permission.CAMERA) }
        LinkRow("Photo access for screenshots and camera roll") { request.launch(imagesPermission) }
        LinkRow("Media session access", if (ForegroundMediaAccess.isAllowed(context)) "Allowed" else "Detect foreground playback") {
            context.open(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
        }
    }
}

@Composable
private fun PopupControls(settings: DictationSettings, edit: DictationEditor, openImageSettings: () -> Unit) {
    var choosingPopup by rememberSaveable { mutableStateOf(false) }
    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        item { LinkRow("Popup design", settings.popupStyle.title) { choosingPopup = true } }
        if (settings.popupStyle == PopupStyle.DOCK) {
            item { DockSizeSetting(settings.dockSizePercent) { size -> edit { it.copy(dockSizePercent = size) } } }
        }
        item { Toggle("Show close button", settings.showCloseButton) { value -> edit { it.copy(showCloseButton = value) } } }
        item { LinkRow("Image button", "Tap behavior, expanded sources, and folders", openImageSettings) }
        item { NumberSetting("Recent images", settings.imageLimit, 1..30) { value -> edit { it.copy(imageLimit = value) } } }
    }
    if (choosingPopup) {
        AlertDialog(
            onDismissRequest = { choosingPopup = false },
            title = { Text("Popup design") },
            text = {
                Column(Modifier.selectableGroup()) {
                    for (style in PopupStyle.entries) {
                        val selected = settings.popupStyle == style
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 52.dp)
                                .selectable(selected, role = Role.RadioButton, onClick = {
                                    edit { it.copy(popupStyle = style) }
                                    choosingPopup = false
                                }),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected, onClick = null)
                            Column {
                                Text(style.title)
                                Text(
                                    when (style) {
                                        PopupStyle.CARD -> "Waveform above an action row"
                                        PopupStyle.BAR -> "Waveform and actions on one line"
                                        PopupStyle.DOCK -> "Compact vertical dock"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { choosingPopup = false }) { Text("Close") } },
        )
    }
}

private val PopupStyle.title get() = when (this) {
    PopupStyle.CARD -> "Card"
    PopupStyle.BAR -> "Bar"
    PopupStyle.DOCK -> "Dock"
}

@Composable
private fun DockSizeSetting(percent: Int, save: (Int) -> Unit) {
    val range = DictationSettings.DOCK_SIZE_RANGE
    var size by remember(percent) { mutableFloatStateOf(percent.toFloat()) }
    Column(Modifier.padding(vertical = 6.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("Dock size")
            Text("${size.roundToInt()}%", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Slider(
            value = size,
            onValueChange = { size = it },
            onValueChangeFinished = { if (size.roundToInt() != percent) save(size.roundToInt()) },
            valueRange = range.first.toFloat()..range.last.toFloat(),
            steps = (range.last - range.first) / 5 - 1,
            modifier = Modifier.semantics { contentDescription = "Dock size" },
        )
    }
}

@Composable
private fun NumberSetting(title: String, number: Int, range: IntRange, save: (Int) -> Unit) {
    var text by remember(number) { mutableStateOf(number.toString()) }
    val value = text.toIntOrNull()?.takeIf { it in range }
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            text, { text = it.take(range.last.toString().length) }, Modifier.weight(1f),
            label = { Text(title) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        )
        TextButton(onClick = { value?.let(save) }, enabled = value != null && value != number) { Text("Save") }
    }
}
