package com.doview.androidmods.ui

import android.Manifest
import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.bus.BusReminderScreen
import com.doview.androidmods.core.ActionPhrase
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.androidCapabilities
import com.doview.androidmods.core.ModFilter
import com.doview.androidmods.core.findMods
import com.doview.androidmods.core.toggleFavorite
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.VolumeAction
import com.doview.androidmods.mods
import com.doview.androidmods.obsidian.ObsidianScreen
import com.doview.androidmods.obsidian.VaultSyncScreen
import com.doview.androidmods.platform.ModsAccessibilityService
import com.doview.androidmods.settings.ProviderConfig
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.mods.brightness.AdaptiveBrightnessTile
import dev.patrickgold.florisboard.mods.recovery.RecoveryReminders
import dev.patrickgold.florisboard.mods.recovery.RecoveryTrigger
import com.doview.androidmods.device.FlashlightScreen
import com.doview.androidmods.device.HeadphonesScreen
import com.doview.androidmods.device.RecoveryHistoryScreen
import dev.patrickgold.florisboard.mods.system.ModSystemSettings
import java.io.ByteArrayOutputStream
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private typealias ConfigEditor = ((ModsConfig) -> ModsConfig) -> Unit

private class FeatureScreen(
    val id: ModId,
    val content: @Composable (ModsConfig, ConfigEditor, (String?) -> Unit) -> Unit,
)

private val featureScreens = listOf(
    FeatureScreen(ModId.DICTATION) { config, edit, navigate ->
        DictationOverview(config.dictation, { transform -> edit { it.copy(dictation = transform(it.dictation)) } }, navigate)
    },
    FeatureScreen(ModId.INSTANT_ACTIONS) { config, edit, navigate ->
        InstantActionsScreen(config.instantActions, config.dictation, navigate) { transform ->
            edit { it.copy(instantActions = transform(it.instantActions)) }
        }
    },
    FeatureScreen(ModId.ROTATION) { config, edit, _ -> AppRulesScreen(config, edit, rotation = true) },
    FeatureScreen(ModId.SCREEN_TIME) { config, edit, _ -> com.doview.androidmods.screentime.ScreenTimeScreen(config, edit) },
    FeatureScreen(ModId.BRIGHTNESS) { config, edit, _ -> BrightnessScreen(config, edit) },
    FeatureScreen(ModId.TAILSCALE) { config, edit, _ ->
        com.doview.androidmods.tailscale.TailScreen(config.tailscale) { change ->
            edit { it.copy(tailscale = change(it.tailscale)) }
        }
    },
    FeatureScreen(ModId.RECOVERY) { config, edit, navigate -> RecoveryScreen(config, edit, navigate) },
    FeatureScreen(ModId.LINK_OPENING) { config, edit, _ ->
        com.doview.androidmods.links.LinkScreen(config.linkRouting) { change ->
            edit { it.copy(linkRouting = change(it.linkRouting)) }
        }
    },
    FeatureScreen(ModId.FLASHLIGHT) { config, edit, _ -> FlashlightScreen(config, edit) },
    FeatureScreen(ModId.HEADPHONES) { config, edit, _ -> HeadphonesScreen(config, edit) },
    FeatureScreen(ModId.BLUETOOTH_HANDOFF) { config, edit, _ ->
        com.doview.androidmods.bluetooth.HandoffSettings(config.bluetoothHandoffEnabled) { enabled ->
            edit { it.setEnabled(ModId.BLUETOOTH_HANDOFF, enabled) }
        }
    },
    FeatureScreen(ModId.HOME_WIFI_HANDOFF) { config, edit, _ ->
        com.doview.androidmods.homewifi.HomeWifiSettings(
            enabled = config.homeWifiHandoffEnabled,
            ssid = config.homeWifiSsid,
            setEnabled = { enabled -> edit { it.setEnabled(ModId.HOME_WIFI_HANDOFF, enabled) } },
            saveSsid = { ssid -> edit { it.copy(homeWifiSsid = ssid) } },
        )
    },
    FeatureScreen(ModId.ROUTINES) { config, edit, navigate ->
        com.doview.androidmods.routines.RoutinesScreen(config, navigate) { enabled ->
            edit { it.setEnabled(ModId.ROUTINES, enabled) }
        }
    },
    FeatureScreen(ModId.NFC_ACTIONS) { config, edit, navigate ->
        com.doview.androidmods.routines.NfcScreen(config, navigate) { enabled ->
            edit { it.setEnabled(ModId.NFC_ACTIONS, enabled) }
        }
    },
    FeatureScreen(ModId.NOTIFICATION_MANAGER) { config, edit, navigate ->
        com.doview.androidmods.notifications.NotificationScreen(config.notifications, navigate) { update ->
            edit { it.copy(notifications = update(it.notifications)) }
        }
    },
    FeatureScreen(ModId.SMART_DND) { config, edit, _ ->
        com.doview.androidmods.device.SmartDndScreen(config.smartDndEnabled) { enabled ->
            edit { it.setEnabled(ModId.SMART_DND, enabled) }
        }
    },
    FeatureScreen(ModId.PHONE_CONTROL) { config, edit, _ -> PhoneControlScreen(config.phoneControlEnabled) { enabled ->
        edit { it.setEnabled(ModId.PHONE_CONTROL, enabled) }
    } },
    FeatureScreen(ModId.OBSIDIAN) { config, edit, navigate ->
        VaultSyncScreen(config.obsidianEnabled, onEnabled = { value -> edit { it.setEnabled(ModId.OBSIDIAN, value) } })
    },
    FeatureScreen(ModId.BUS_REMINDER) { config, edit, _ ->
        BusReminderScreen(config.busReminderEnabled) { enabled -> edit { it.setEnabled(ModId.BUS_REMINDER, enabled) } }
    },
    FeatureScreen(ModId.REMOTE_SEND) { config, edit, navigate ->
        val context = LocalContext.current
        Column(Modifier.padding(16.dp)) {
            Toggle("Remote Send", config.remoteSendEnabled) { enabled ->
                edit { it.setEnabled(ModId.REMOTE_SEND, enabled) }
            }
            com.doview.androidmods.remotesend.RemoteSendLayoutPreference(config.remoteSendPresentation) { value ->
                edit { it.copy(remoteSendPresentation = value) }
            }
            LinkRow("Home dictation", "Follow the active PC and route Remmina sessions") { navigate("remote-send-home") }
            LinkRow("Devices", "Pair, approve, test or revoke a connection") { navigate("remote-send-devices") }
            LinkRow("History") { navigate("remote-send-history") }
            LinkRow("Open Remote Send") {
                com.doview.androidmods.remotesend.RemoteSendActivity.open(context)
            }
        }
    },
    FeatureScreen(ModId.KEYBOARD) { config, edit, _ -> KeyboardScreen(config, edit) },
    FeatureScreen(ModId.CLIPBOARD) { config, edit, navigate ->
        val context = LocalContext.current
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Toggle("Clipboard and Quick Actions", config.clipboardEnabled) { enabled ->
                edit { it.setEnabled(ModId.CLIPBOARD, enabled) }
            }
            LinkRow("Retention and history") { navigate("clipboard-retention") }
            LinkRow("Image Tools · OCR model") { navigate("image-tools-ocr") }
            Button(enabled = config.clipboardEnabled, onClick = {
                if (!ModsAccessibilityService.openClipboard()) context.notice("Enable Android Mods accessibility to open Clipboard.")
            }) { Text("Open Clipboard") }
        }
    },
).associateBy { it.id.id }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModsRoot(screen: String?, obsidianQuery: String = "", navigate: (String?) -> Unit) {
    val context = LocalContext.current
    val app = context.mods
    val usingKeyboard = keyboardSelected()
    val config by app.config.collectAsStateWithLifecycle()
    val unavailable by app.settingsUnavailable.collectAsStateWithLifecycle()
    val current = config
    val scope = rememberCoroutineScope()
    val flowState = rememberSaveableStateHolder()
    val edit: ConfigEditor = { transform ->
        scope.launch {
            try { app.settings.edit(transform) }
            catch (_: Exception) { context.notice("Could not save settings") }
        }
    }
    val feature = featureScreens[screen]
    val controlsPage = DictationControlPage.entries.firstOrNull { it.route == screen }
    val editDictation: DictationEditor = { update -> edit { it.copy(dictation = update(it.dictation)) } }
    val title = feature?.id?.title ?: controlsPage?.title ?: when (screen) {
        "history" -> "Dictation history"
        "remote-send-home" -> "Home dictation"
        "remote-send-devices" -> "Devices"
        "remote-send-history" -> "History"
        "clipboard-retention" -> "Clipboard retention"
        "image-tools-ocr" -> "OCR model"
        "obsidian-sync" -> "Vault sync"
        "recovery-history" -> "Recovery history"
        "dictation-logging" -> "Logging"
        "dictation-image-sources" -> "Image button"
        "dictation-runs", FLOW_HISTORY_ROUTE -> "Dictation runs"
        "dictation-prompts" -> "Prompts"
        "dictation-evals" -> "Dictation evals"
        "instant-action-evals" -> "Instant Actions evals"
        "instant-action-history" -> "Instant Actions history"
        "instant-action-resolver", "provider", "catalog-provider", FLOW_MODELS_ROUTE -> "Models & providers"
        "instant-action-catalog", FLOW_ACTIONS_ROUTE -> "Actions"
        ACTION_FLOW_ROUTE -> "Flow"
        DICTATION_CONTROLS -> "Controls"
        "rules" -> "Dictation app rules"
        "backup" -> "Profiles & appearance"
        else -> "Dovie’s Android Mods"
    }
    val back: () -> Unit = {
        navigate(when {
            screen in setOf("remote-send-home", "remote-send-devices", "remote-send-history") -> ModId.REMOTE_SEND.id
            screen in setOf("clipboard-retention", "image-tools-ocr") -> ModId.CLIPBOARD.id
            screen == "obsidian-sync" -> ModId.OBSIDIAN.id
            screen == "recovery-history" -> ModId.RECOVERY.id
            screen == "dictation-runs" || screen == "dictation-logging" -> "history"
            screen in setOf(FLOW_HISTORY_ROUTE, FLOW_ACTIONS_ROUTE, FLOW_MODELS_ROUTE) -> ACTION_FLOW_ROUTE
            screen in setOf("instant-action-evals", "instant-action-history", "instant-action-resolver", "instant-action-catalog", ACTION_FLOW_ROUTE) -> ModId.INSTANT_ACTIONS.id
            screen == "dictation-image-sources" -> DictationControlPage.POPUP.route
            controlsPage != null || screen == "rules" -> DICTATION_CONTROLS
            screen in setOf("history", "dictation-evals", "dictation-prompts", "provider", DICTATION_CONTROLS) -> ModId.DICTATION.id
            else -> null
        })
    }
    BackHandler(screen != null, back)
    val backDispatcher = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    ModsTheme(current?.appearance ?: "system") {
        val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
        val view = androidx.compose.ui.platform.LocalView.current
        val activity = context as? android.app.Activity
        SideEffect {
            if (activity != null) {
                androidx.core.view.WindowCompat.getInsetsController(activity.window, view).isAppearanceLightStatusBars = light
            }
        }
        Scaffold(topBar = {
            TopAppBar(title = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (screen == null) AppHeaderIcon()
                    else feature?.let { ModBadge(it.id, if (it.id == ModId.KEYBOARD) usingKeyboard else current?.enabled(it.id) == true) }
                    Text(title)
                }
            }, navigationIcon = {
                if (screen != null) ModBackButton {
                    if (screen in setOf(ModId.NOTIFICATION_MANAGER.id, ModId.ROUTINES.id, ModId.NFC_ACTIONS.id) && backDispatcher != null) backDispatcher.onBackPressed()
                    else back()
                }
            }, actions = {
                if (screen == null && current != null) {
                    var expanded by remember { mutableStateOf(false) }
                    Box {
                        IconButton(onClick = { expanded = true }) {
                            Icon(painterResource(R.drawable.mods_overlay_settings), contentDescription = "Settings")
                        }
                        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                            settingsDestinations.forEach { page ->
                                DropdownMenuItem(text = { Text(page.label) }, onClick = {
                                    expanded = false
                                    navigate(page.route)
                                })
                            }
                        }
                    }
                }
            }, colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow))
        }) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                if (current == null) {
                    if (unavailable) {
                        Text("Settings could not be opened. Your existing data is still on this device.",
                            Modifier.align(Alignment.Center).padding(24.dp))
                    } else CircularProgressIndicator(Modifier.align(Alignment.Center))
                } else if (screen == ModId.OBSIDIAN.id && obsidianQuery.isNotBlank()) {
                    ObsidianScreen(current.obsidianEnabled, initialQuery = obsidianQuery,
                        onEnabled = { enabled -> edit { it.setEnabled(ModId.OBSIDIAN, enabled) } })
                } else if (feature != null) {
                    feature.content(current, edit, navigate)
                } else if (controlsPage != null) {
                    DictationControlSettings(controlsPage, current.dictation, editDictation) { navigate("dictation-image-sources") }
                } else when (screen) {
                    "remote-send-home" -> com.doview.androidmods.remotesend.HomeSettings(
                        current.remoteSendEnabled, current.dictation.enabled && current.dictation.volumeEnabled,
                    ) { navigate("remote-send-devices") }
                    "remote-send-devices", "remote-send-history" ->
                        com.doview.androidmods.remotesend.RemoteSendManagement(
                            screen == "remote-send-history", current.remoteSendPresentation, current.remoteSendEnabled)
                    "clipboard-retention" -> com.doview.androidmods.quickactions.ClipboardRetentionSettings(
                        current.clipboardRetention) { change -> edit { it.copy(clipboardRetention = change) } }
                    "image-tools-ocr" -> com.doview.androidmods.quickactions.OcrModelSettings(
                        current.ocr, current.instantActions.resolver) { change -> edit { it.copy(ocr = change) } }
                    "history" -> Column {
                        LinkRow("Logging", "Saved transcripts, recordings, and delivery-failure screenshots") {
                            navigate("dictation-logging")
                        }
                        HistoryScreen(current.dictation) { navigate("dictation-runs") }
                    }
                    "obsidian-sync" -> VaultSyncScreen(current.obsidianEnabled)
                    "recovery-history" -> RecoveryHistoryScreen()
                    "dictation-image-sources" -> ImageSourceSettings(current.dictation, editDictation)
                    "dictation-logging" -> DictationLogging(current.dictation, editDictation)
                    "dictation-runs", FLOW_HISTORY_ROUTE -> RunHistoryScreen()
                    "dictation-evals" -> DictationEvalsScreen()
                    "dictation-prompts" -> DictationPromptsScreen(current.dictation, editDictation)
                    "instant-action-evals" -> InstantActionEvalsScreen(current.instantActions.resolver)
                    "instant-action-history" -> RunHistoryScreen(actionsOnly = true)
                    ACTION_FLOW_ROUTE -> flowState.SaveableStateProvider(ACTION_FLOW_ROUTE) {
                        ActionFlowScreen(current.instantActions, navigate)
                    }
                    "instant-action-catalog", FLOW_ACTIONS_ROUTE -> InstantActionCatalog(current.instantActions) { update ->
                        edit { it.copy(instantActions = update(it.instantActions)) }
                    }
                    "instant-action-resolver", "provider", "catalog-provider", FLOW_MODELS_ROUTE -> ModelsAndProvidersScreen(
                        current.dictation, editDictation, current.instantActions.resolver,
                        editResolver = { replacement -> edit { it.copy(instantActions = it.instantActions.copy(resolver = replacement)) } },
                        showActionDetailsFirst = screen == "instant-action-resolver" || screen == FLOW_MODELS_ROUTE, config = current, editConfig = edit,
                    )
                    "backup" -> BackupScreen(current, edit)
                    DICTATION_CONTROLS -> DictationControls(navigate)
                    "rules" -> AppRulesScreen(current, edit, rotation = false)
                    else -> flowState.SaveableStateProvider("home") { HomeScreen(current.copy(keyboardTools = usingKeyboard), edit, navigate) }
                }
            }
        }
    }
}

@Composable
private fun HomeScreen(config: ModsConfig, edit: ConfigEditor, navigate: (String?) -> Unit) {
    var search by rememberSaveable { mutableStateOf("") }
    val query = search.trim()
    var filter by rememberSaveable { mutableStateOf(ModFilter.ALL) }
    val mods = remember(config, query, filter) { findMods(config, query, filter) }
    val destinations = remember(query, filter) {
        if (filter != ModFilter.ALL || query.isEmpty()) emptyList() else settingsDestinations.filter { route ->
            query.split(' ').all { word -> (route.label + " " + route.detail).contains(word, ignoreCase = true) }
        }
    }
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    var cancelDictation by remember { mutableStateOf<(() -> Unit)?>(null) }
    DisposableEffect(Unit) { onDispose { cancelDictation?.invoke() } }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 12.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OverlayDesign.ActionGap.dp)) {
            OutlinedTextField(search, { search = it }, Modifier.weight(1f).semantics { contentDescription = "Search mods" },
                placeholder = { Text("Search mods") },
                leadingIcon = { Icon(painterResource(android.R.drawable.ic_menu_search), contentDescription = null) },
                trailingIcon = {
                    if (search.isNotEmpty()) IconButton(onClick = { search = "" }) {
                        Icon(painterResource(R.drawable.mods_overlay_close), contentDescription = "Clear search")
                    }
                },
                shape = RoundedCornerShape(18.dp), singleLine = true)
            FilledTonalIconButton(onClick = {
                val recording = cancelDictation
                if (recording != null) {
                    recording()
                    cancelDictation = null
                } else {
                    keyboard?.hide()
                    cancelDictation = ModsAccessibilityService.captureText { value ->
                        cancelDictation = null
                        if (value != null) search = value
                    }
                    if (cancelDictation == null) context.notice("Dictation is unavailable")
                }
            }, modifier = Modifier.size(OverlayDesign.TouchTarget.dp)) {
                Icon(painterResource(if (cancelDictation == null) R.drawable.mods_icon_microphone else R.drawable.mods_overlay_close),
                    contentDescription = if (cancelDictation == null) "Dictate search" else "Cancel search dictation")
            }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (option in ModFilter.entries) {
                val label = when (option) {
                    ModFilter.ALL -> "All mods"
                    ModFilter.FAVORITES -> "Favorites · ${config.favoriteModIds.size}"
                    ModFilter.ENABLED -> "Enabled"
                    ModFilter.DISABLED -> "Disabled"
                }
                Surface(selected = filter == option, onClick = { filter = option },
                    shape = RoundedCornerShape(8.dp),
                    color = if (filter == option) colors.primaryContainer else colors.surface,
                    border = if (filter == option) null else BorderStroke(1.dp, colors.outlineVariant)) {
                    Text(label, Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        style = MaterialTheme.typography.labelLarge, maxLines = 1)
                }
            }
        }
        // Restore scroll on Back. A different search or filter starts at its own first result.
        val listState = key(query, filter) { androidx.compose.foundation.lazy.rememberLazyListState() }
        LazyColumn(Modifier.weight(1f), state = listState, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(destinations, key = { "setting-" + it.route }, contentType = { "setting" }) { page ->
                LinkRow(page.label, page.detail) { navigate(page.route) }
            }
            items(mods, key = { it.id }, contentType = { "mod" }) { mod ->
                val enabled = config.enabled(mod)
                Surface(onClick = { navigate(mod.id) }, shape = RoundedCornerShape(14.dp),
                    color = colors.surfaceContainer, border = BorderStroke(1.dp, colors.outlineVariant)) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        ModBadge(mod, enabled)
                        val info = androidCapabilities.getValue(mod)
                        val favorite = mod.id in config.favoriteModIds
                        Column(Modifier.weight(1f)) {
                            Text("${info.category} · " + if (enabled) "On" else "Off",
                                color = if (enabled) colors.primary else colors.onSurfaceVariant,
                                style = MaterialTheme.typography.labelMedium)
                            Text(mod.title, style = MaterialTheme.typography.titleMedium)
                            Text(info.description, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                        }
                        IconToggleButton(checked = favorite, onCheckedChange = { edit { it.toggleFavorite(mod) } }) {
                            Icon(painterResource(if (favorite) R.drawable.mods_favorite else R.drawable.mods_favorite_outline),
                                contentDescription = if (favorite) "Remove ${mod.title} from favorites" else "Favorite ${mod.title}")
                        }
                    }
                }
            }
            if (mods.isEmpty() && destinations.isEmpty()) item("empty") {
                Text(if (filter == ModFilter.FAVORITES && query.isEmpty()) "Tap the star beside a mod to keep it here."
                    else if (filter != ModFilter.ALL) "No matching mods in this filter."
                    else "No settings match your search.", Modifier.padding(12.dp), color = colors.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun InstantActionsScreen(
    settings: InstantActionsSettings,
    dictation: DictationSettings,
    navigate: (String?) -> Unit,
    edit: ((InstantActionsSettings) -> InstantActionsSettings) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var vault by remember(settings.vault) { mutableStateOf(settings.vault) }
    var token by remember { mutableStateOf("") }
    var connected by remember { mutableStateOf(false) }
    var choosingModel by rememberSaveable { mutableStateOf(false) }
    val modelOptions by produceState(emptyList<FileModelOption>(), dictation.savedFileModels) {
        value = withContext(Dispatchers.IO) {
            val store = context.mods.settings
            val configured = runCatching { store.provider.read() }
                .getOrDefault(ProviderConfig(ProviderConfig.OPENAI_ENDPOINT, "gpt-4o-mini-transcribe", ""))
            val openAiSaved = runCatching { store.hasOpenAiKey(configured) }.getOrDefault(false)
            val live = FileModelOption(InstantActionsSettings.LIVE_MODEL, "GPT-Live-Transcribe", "OpenAI · Live", openAiSaved)
            (listOf(live) + fileModelOptions(dictation, configured, store.groqConfigured, openAiSaved)).distinctBy(FileModelOption::id)
        }
    }
    val selectedModel = modelOptions.firstOrNull { it.id == settings.transcriptionModelId }
    var editPhrase by rememberSaveable { mutableStateOf(false) }
    var phraseDraft by rememberSaveable { mutableStateOf("") }
    if (editPhrase) {
        val phrase = phraseDraft.trim().replace(Regex("""\s+"""), " ")
        AlertDialog(
            onDismissRequest = { editPhrase = false },
            title = { Text("Custom activation phrase") },
            text = {
                OutlinedTextField(
                    value = phraseDraft,
                    onValueChange = { phraseDraft = it },
                    label = { Text("Phrase") },
                    supportingText = { Text("Say it first, then give your command.") },
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = phrase.any(Char::isLetterOrDigit),
                    onClick = {
                        edit { it.copy(actionPhrase = ActionPhrase.CUSTOM, customActionPhrase = phrase) }
                        editPhrase = false
                    },
                ) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editPhrase = false }) { Text("Cancel") } },
        )
    }
    LaunchedEffect(Unit) {
        connected = withContext(Dispatchers.IO) {
            runCatching {
                context.mods.settings.todoist.let { it.configured && it.read().token.isNotBlank() }
            }.getOrDefault(false)
        }
    }
    fun saveToken(value: String) {
        scope.launch {
            val saved = withContext(Dispatchers.IO) {
                runCatching {
                    context.mods.settings.todoist.save(ProviderConfig("https://api.todoist.com/api/v1", "", value))
                }.isSuccess
            }
            if (saved) {
                connected = value.isNotBlank()
                token = ""
            } else context.notice("Could not save Todoist access")
        }
    }
    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        item { Toggle("Route actions during dictation", settings.enabled) { value -> edit { it.copy(enabled = value) } } }
        item {
            Toggle("Protect ChatGPT conversations", settings.protectChatGptComposer) { value -> edit { it.copy(protectChatGptComposer = value) } }
            Text("In ChatGPT, start with “${settings.activationPhrase}” for a device action. Other speech goes directly to the composer.",
                Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
        }
        item {
            Toggle("Require activation phrase in every app", settings.requireActionPhrase) { value ->
                edit { it.copy(requireActionPhrase = value) }
            }
        }
        item {
            ListItem(
                headlineContent = { Text("Activation phrase") },
                supportingContent = { Text("Start with “${settings.activationPhrase},” then say what to do.") },
                trailingContent = {
                    ActionEvalMenu(settings.actionPhrase.label, ActionPhrase.entries.associate { it.name to it.label }) { choice ->
                        val selected = ActionPhrase.valueOf(choice)
                        if (selected == ActionPhrase.CUSTOM) {
                            phraseDraft = settings.customActionPhrase
                            editPhrase = true
                        } else edit { it.copy(actionPhrase = selected) }
                    }
                },
            )
        }
        item {
            ListItem(
                headlineContent = { Text("Overlay progress") },
                supportingContent = { Text("Verbose keeps each step visible below the overlay.") },
                trailingContent = {
                    ActionEvalMenu(if (settings.verboseOverlay) "Verbose" else "Compact",
                        mapOf("compact" to "Compact", "verbose" to "Verbose")) { mode ->
                        edit { it.copy(verboseOverlay = mode == "verbose") }
                    }
                },
            )
        }
        item { LinkRow("Actions", "Browse and enable individual actions or entire groups") { navigate("instant-action-catalog") } }
        item { LinkRow("Flow", "Explore routing, follow-up questions, and request JSON") { navigate(ACTION_FLOW_ROUTE) } }
        item {
            Toggle("Share window screenshot", settings.screenContext) { value -> edit { it.copy(screenContext = value) } }
            Text("Sends the current app window to OpenAI for routing on Android 14 or later. Protected windows are skipped. The app keeps no screenshot in history.",
                Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
        }
        item {
            Toggle("Share recent text", settings.shareRecentText) { value -> edit { it.copy(shareRecentText = value) } }
            Text("Sends clipboard text and recent saved dictations to OpenAI to help choose an action.",
                Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
        }
        item {
            Toggle("Share recent images", settings.shareRecentImages) { value -> edit { it.copy(shareRecentImages = value) } }
            Text("Sends the clipboard image and recent screenshots to OpenAI to help choose an action.",
                Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
        }
        if (settings.shareRecentText || settings.shareRecentImages) {
            item {
                ListItem(
                    headlineContent = { Text("Recent items per type") },
                    supportingContent = { Text("Newest first. Shared items stay out of run history.") },
                    trailingContent = {
                        ActionEvalMenu(settings.recentHistoryLimit.toString(),
                            InstantActionsSettings.RECENT_HISTORY_RANGE.associate { it.toString() to it.toString() }) { count ->
                            edit { it.copy(recentHistoryLimit = count.toInt()) }
                        }
                    },
                )
            }
        }
        item { LinkRow("History", "See what happened in each action run") { navigate("instant-action-history") } }
        item { LinkRow("Evals", "Test action routing and details") { navigate("instant-action-evals") } }
        item {
            val label = selectedModel?.let { "${it.title} · ${if (it.id == InstantActionsSettings.LIVE_MODEL) "Live" else "File"}" }
            LinkRow("Transcription model", label ?: if (modelOptions.isEmpty()) "Loading models" else "Choose a saved model") {
                choosingModel = true
            }
        }
        item {
            LinkRow("Action details model", "${settings.resolver.model} · ${settings.resolver.provider.title}") {
                navigate("instant-action-resolver")
            }
        }
        item {
            OutlinedTextField(vault, { vault = it.take(200) }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("Obsidian vault") }, supportingText = { Text("Leave blank to use the current vault") })
            TextButton(onClick = { edit { it.copy(vault = vault.trim()) } }, enabled = vault.trim() != settings.vault) { Text("Save vault") }
        }
        item {
            OutlinedTextField(token, { token = it.trim().take(512) }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("Todoist API token") }, visualTransformation = PasswordVisualTransformation(),
                supportingText = { Text(if (connected) "Connected for direct task creation" else "Without a token, commands open a Todoist draft") })
            Row {
                TextButton(onClick = { saveToken(token) }, enabled = token.isNotBlank()) { Text("Save token") }
                if (connected) TextButton(onClick = { saveToken("") }) { Text("Disconnect") }
            }
        }
    }
    if (choosingModel) {
        AlertDialog(
            onDismissRequest = { choosingModel = false },
            title = { Text("Transcription model") },
            text = {
                LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                    item("method") {
                        Text("Live streams audio. File models get the first three seconds, or the whole recording if you stop sooner.",
                            style = MaterialTheme.typography.bodySmall)
                    }
                    items(modelOptions, key = FileModelOption::id) { model ->
                        FileModelChoice(model, selected = model.id == settings.transcriptionModelId, onSelect = {
                            edit { it.copy(transcriptionModelId = model.id) }
                            choosingModel = false
                        })
                    }
                }
            },
            confirmButton = { TextButton(onClick = { choosingModel = false }) { Text("Close") } },
        )
    }
}

@Composable
private fun AppRulesScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit, rotation: Boolean) {
    val context = LocalContext.current
    val apps by produceState(emptyList<Pair<String, String>>()) { value = context.launchableApps() }
    var query by rememberSaveable { mutableStateOf("") }
    var chosen by remember { mutableStateOf<Pair<String, String>?>(null) }
    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        if (rotation) {
            item { Toggle("Rotate in selected apps", config.rotationEnabled) { value -> edit { it.copy(rotationEnabled = value) } } }
            item { LinkRow("Allow changes to system settings") { context.startActivity(ModSystemSettings.permissionIntent(context)) } }
            item { LinkRow("Accessibility") { context.open(Settings.ACTION_ACCESSIBILITY_SETTINGS) } }
        }
        item { OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), label = { Text("Find an app") }, singleLine = true) }
        val selectedPackages = if (rotation) config.rotationApps else
            config.dictation.volumeRules.keys + config.dictation.sendRules.keys + config.dictation.sendWithEnter
        val visibleApps = (apps + selectedPackages.sorted().map { it to it }).distinctBy { it.first }
            .filter { (id, label) -> id.contains(query, true) || label.contains(query, true) }
        items(visibleApps, key = { it.first }) { app ->
            val (id, label) = app
            if (rotation) {
                Toggle(label, id in config.rotationApps) { selected ->
                    edit { it.copy(rotationApps = if (selected) it.rotationApps + id else it.rotationApps - id) }
                }
            } else {
                LinkRow(label, config.dictation.volumeRules[id]?.displayName() ?: "Use global settings") { chosen = app }
            }
        }
    }
    chosen?.let { (pkg, label) ->
        AlertDialog(onDismissRequest = { chosen = null }, title = { Text(label) }, text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                (listOf(null) + VolumeAction.entries).forEach { action ->
                    val description = action?.displayName() ?: "Inherit volume behavior"
                    val selected = config.dictation.volumeRules[pkg] == action
                    TextButton(onClick = {
                        edit {
                            val rules = it.dictation.volumeRules
                            it.copy(dictation = it.dictation.copy(volumeRules = if (action == null) rules - pkg else rules + (pkg to action)))
                        }
                    }) { Text(if (selected) "✓ $description" else description) }
                }
                listOf(null to "Inherit Auto Send", true to "Auto Send on", false to "Auto Send off").forEach { (value, description) ->
                    val selected = config.dictation.sendRules[pkg] == value
                    TextButton(onClick = {
                        edit {
                            val rules = it.dictation.sendRules
                            it.copy(dictation = it.dictation.copy(sendRules = if (value == null) rules - pkg else rules + (pkg to value)))
                        }
                    }) { Text(if (selected) "✓ $description" else description) }
                }
                Toggle("Send with Enter key", pkg in config.dictation.sendWithEnter) { enabled ->
                    edit {
                        val apps = it.dictation.sendWithEnter
                        it.copy(dictation = it.dictation.copy(sendWithEnter = if (enabled) apps + pkg else apps - pkg))
                    }
                }
            }
        }, confirmButton = { TextButton(onClick = { chosen = null }) { Text("Done") } })
    }
}

private fun VolumeAction.displayName() = when (this) {
    VolumeAction.DEFAULT -> "Allow with global press mode"
    VolumeAction.TAP -> "Single press"
    VolumeAction.HOLD -> "Long hold"
    VolumeAction.LOWER_VOLUME -> "Control volume"
    VolumeAction.LOWER_VOLUME_DURING_CALL -> "Control volume during calls"
}

@Composable
private fun BrightnessScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    Column(Modifier.padding(16.dp)) {
        Toggle("Adaptive brightness tile", config.brightnessEnabled) { value -> edit { it.copy(brightnessEnabled = value) } }
        LinkRow("Allow changes to system settings") { context.startActivity(ModSystemSettings.permissionIntent(context)) }
        if (Build.VERSION.SDK_INT >= 33) {
            LinkRow("Add Quick Settings tile") {
                context.getSystemService(StatusBarManager::class.java).requestAddTileService(
                    ComponentName(context, AdaptiveBrightnessTile::class.java), "Adaptive brightness",
                    Icon.createWithResource(context, android.R.drawable.ic_menu_day), context.mainExecutor,
                ) {}
            }
        }
    }
}

@Composable
private fun PhoneControlScreen(enabled: Boolean, change: (Boolean) -> Unit) {
    val context = LocalContext.current
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Toggle("Phone Control", enabled, change)
        Text("See when the assistant is about to use your phone and what it plans to do.")
        Text("Tap Pause to take over after the current step. Paused · Your turn confirms the handoff. Tap Resume when you’re ready.",
            style = MaterialTheme.typography.bodyMedium)
        Text("Drag the notice up or down, or swipe it toward either side. Tap the edge tab to bring it back.",
            style = MaterialTheme.typography.bodyMedium)
        Text("Messages have a Got it button. Permission requests wait for Allow or Decline.",
            style = MaterialTheme.typography.bodyMedium)
        LinkRow("Accessibility settings") { context.open(Settings.ACTION_ACCESSIBILITY_SETTINGS) }
    }
}

@Composable
private fun RecoveryScreen(config: ModsConfig, edit: ConfigEditor, navigate: (String) -> Unit) {
    val context = LocalContext.current
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
        LinkRow("Tailscale", "Reconnect delay and exit node timer") { navigate(ModId.TAILSCALE.id) }
        Toggle("Service recovery", config.recoveryEnabled) { value -> edit { it.copy(recoveryEnabled = value) } }
        if (config.recoveryEnabled) {
            Toggle("Start Shizuku automatically", config.recoveryAutoStartShizuku) { value ->
                edit { it.copy(recoveryAutoStartShizuku = value) }
            }
            Text("On Wi-Fi, briefly opens Shizuku when unlocked. Waits during camera use, recording, calls, detected playback and sensitive prompts.")
            Toggle("Start Termux automatically", config.recoveryAutoStartTermux) { value ->
                edit { it.copy(recoveryAutoStartTermux = value) }
            }
            Text("Restores SSH in the background. Shows a reminder if the connection stays down.")
        }
        if (Build.VERSION.SDK_INT >= 33) LinkRow("Allow notifications") { request.launch(Manifest.permission.POST_NOTIFICATIONS) }
        LinkRow("Allow background Termux start") { request.launch(RecoveryReminders.TERMUX_PERMISSION) }
        LinkRow("Start Termux") { context.startActivity(RecoveryReminders.startIntent(context)) }
        LinkRow("Recovery history", "Health changes, attempts, and reminders", open = { navigate("recovery-history") })
        if (config.recoveryEnabled) LinkRow("Schedule a check") {
            RecoveryReminders.recheck(context, trigger = RecoveryTrigger.MANUAL)
        }
    }
}

@Composable
private fun BackupScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<ModsConfig?>(null) }
    val write = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) scope.launch {
            val success = withContext(Dispatchers.IO) {
                runCatching {
                    val stream = context.contentResolver.openOutputStream(uri, "wt") ?: error("No output stream")
                    stream.use { it.write(ModsConfig.json.encodeToString(config).encodeToByteArray()) }
                }.isSuccess
            }
            context.notice(if (success) "Settings exported" else "Settings export failed")
        }
    }
    val read = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            pending = withContext(Dispatchers.IO) {
                runCatching {
                    val input = context.contentResolver.openInputStream(uri) ?: error("No input stream")
                    val raw = input.use { stream ->
                        val output = ByteArrayOutputStream()
                        val chunk = ByteArray(8192)
                        while (true) {
                            val count = stream.read(chunk)
                            if (count == -1) break
                            require(output.size() + count <= 1_048_576)
                            output.write(chunk, 0, count)
                        }
                        output.toByteArray().decodeToString()
                    }
                    val envelope = ModsConfig.json.parseToJsonElement(raw).jsonObject
                    require(envelope["format"]?.jsonPrimitive?.content == "dovies-android-mods")
                    require(envelope["schemaVersion"]?.jsonPrimitive?.intOrNull == 1)
                    ModsConfig.decode(raw)
                }.getOrNull()
            }
            if (pending == null) context.notice("That settings file could not be imported")
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
        CatalogSettings(config, edit)
        LinkRow("Export settings") { write.launch("android-mods-settings.json") }
        LinkRow("Import settings") { read.launch(arrayOf("application/json", "text/plain")) }
        Text("Provider credentials, recordings, and Android grants stay on this device.")
    }
    pending?.let { incoming ->
        val enabled = ModId.entries.filter(incoming::enabled).joinToString { it.title }.ifEmpty { "None" }
        AlertDialog(onDismissRequest = { pending = null }, title = { Text("Import settings") },
            text = { Text("Enabled mods after import: $enabled. This replaces your current mod preferences.") },
            confirmButton = { TextButton(onClick = { edit { incoming }; pending = null }) { Text("Import") } },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("Cancel") } })
    }
}

@Composable
internal fun LinkRow(title: String, detail: String? = null, open: () -> Unit) {
    ListItem(
        modifier = Modifier.clickable(role = Role.Button, onClick = open),
        headlineContent = { Text(title) },
        supportingContent = detail?.let { { Text(it) } },
        trailingContent = { SettingsChevron() },
    )
}

@Composable
private fun SettingsChevron() {
    Text("›", Modifier.clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.titleLarge)
}

@Composable
internal fun Toggle(title: String, checked: Boolean, change: (Boolean) -> Unit) {
    ListItem(
        modifier = Modifier.toggleable(checked, role = Role.Switch, onValueChange = change),
        headlineContent = { Text(title) },
        trailingContent = { Switch(checked, onCheckedChange = null) },
    )
}

internal fun Context.notice(message: String) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show() }
internal fun Context.open(action: String) {
    runCatching { startActivity(Intent(action)) }.onFailure { notice("Settings are unavailable on this device") }
}

@Suppress("DEPRECATION")
internal suspend fun Context.launchableApps(): List<Pair<String, String>> = withContext(Dispatchers.IO) {
    val pm = packageManager
    pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
        .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
        .distinctBy { it.first }.sortedBy { it.second.lowercase() }
}
