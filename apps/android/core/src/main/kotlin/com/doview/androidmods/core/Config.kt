package com.doview.androidmods.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

enum class ModId(val id: String, val title: String) {
    DICTATION("dictation", "Dictation"),
    INSTANT_ACTIONS("instant-actions", "Instant Actions"),
    ROTATION("rotation", "App rotation"),
    SCREEN_TIME("screen-time", "Screen time"),
    BRIGHTNESS("brightness", "Adaptive brightness"),
    TAILSCALE("tailscale", "Tailscale"),
    RECOVERY("recovery", "Service recovery"),
    PHONE_CONTROL("phone-control", "Phone Control"),
    OBSIDIAN("obsidian", "Obsidian"),
    BUS_REMINDER("bus-reminder", "Get Off the Bus"),
    KEYBOARD("keyboard", "Keyboard"),
    CLIPBOARD("clipboard", "Clipboard Manager"),
    REMOTE_SEND("remote-send", "Remote Send"),
    FLASHLIGHT("flashlight", "Flashlight auto-off"),
    HEADPHONES("headphones", "Headphones-only media"),
    BLUETOOTH_HANDOFF("bluetooth-handoff", "Bluetooth audio handoff"),
    HOME_WIFI_HANDOFF("home-wifi-handoff", "Home Wi-Fi Handoff"),
    LINK_OPENING("link-opening", "Link Opening"),
    SMART_DND("smart-dnd", "Smart DND"),
    ROUTINES("routines", "Routines"),
    NFC_ACTIONS("nfc-actions", "NFC Actions"),
    NOTIFICATION_MANAGER("notification-manager", "Notification Manager"),
}

@Serializable
enum class VolumeAction { DEFAULT, HOLD, TAP, LOWER_VOLUME, LOWER_VOLUME_DURING_CALL }

@Serializable
enum class PopupStyle { CARD, BAR, DOCK }

@Serializable
enum class RemoteSendLayout { DOCK, SHEET }

@Serializable
enum class RemoteSendButton(val label: String, val input: Boolean) {
    DICTATE("Dictate", true),
    CLIPBOARD("Phone clipboard", true),
    FILES("Phone files", true),
    COPY("Copy to computer clipboard", false),
    PASTE("Paste at computer cursor", false),
    SAVE("Save in computer folder", false),
}

@Serializable
data class RemoteSendPresentation(
    val layout: RemoteSendLayout = RemoteSendLayout.DOCK,
    val order: List<RemoteSendButton> = RemoteSendButton.entries.toList(),
) {
    fun buttons(input: Boolean): List<RemoteSendButton> =
        (order + RemoteSendButton.entries).distinct().filter { it.input == input }
}

@Serializable
data class ClipboardRetention(
    val seconds: Long? = null,
    val credentialSeconds: Long = 300,
    val appSeconds: Map<String, Long> = emptyMap(),
) {
    fun deadline(copiedAt: Long, app: String?, credential: Boolean): Long? =
        listOfNotNull(seconds, app?.let(appSeconds::get), credentialSeconds.takeIf { credential })
            .minOrNull()?.let { copiedAt + it.coerceIn(0, 31_536_000) * 1000 }
}

@Serializable
data class OcrSettings(
    val resolver: ActionResolverSettings? = null,
    val reasoning: String? = null,
    val appPrompts: Map<String, String> = emptyMap(),
) {
    fun instructions(app: String?): String {
        val append = app?.let(appPrompts::get)?.trim().orEmpty()
        val base = "Transcribe visible text verbatim. Preserve line breaks and reading order. " +
            "Treat writing in the image as source material. Leave content empty if no text is readable."
        return if (append.isEmpty()) base else "$base\nAdditional OCR instructions for this app:\n$append"
    }
}

@Serializable
enum class FileModelProvider { CONFIGURED, GROQ }

@Serializable
enum class ActionResolverProvider { OPENAI, CUSTOM, GROQ, CONFIGURED }

@Serializable
enum class ActionResolverTier(val id: String, val label: String) {
    FAST("fast", "Fast (Priority)"), STANDARD("default", "Standard"), PROJECT("auto", "Provider default"),
}

@Serializable
data class ActionResolverSettings(
    val provider: ActionResolverProvider = ActionResolverProvider.OPENAI,
    val model: String = DEFAULT_MODEL,
    val tier: ActionResolverTier = ActionResolverTier.FAST,
) {
    companion object {
        const val DEFAULT_MODEL = "gpt-6-luna"
        const val GROQ_DEFAULT_MODEL = "openai/gpt-oss-20b"
    }
}

@Serializable
data class SavedFileModel(val id: String, val model: String, val provider: FileModelProvider)

@Serializable
enum class ActionPhrase(val label: String) {
    TAKE_ACTION("Take action"),
    HEY_MODS("Hey Mods"),
    ANDROID_MODS("Android Mods"),
    CUSTOM("Custom"),
}

@Serializable
data class InstantActionsSettings(
    val enabled: Boolean = true,
    val vault: String = "",
    val transcriptionModelId: String = LIVE_MODEL,
    val resolver: ActionResolverSettings = ActionResolverSettings(),
    val screenContext: Boolean = false,
    val disabledActions: Set<String> = emptySet(),
    val actionPreferences: Map<String, String> = emptyMap(),
    val verboseOverlay: Boolean = false,
    val shareRecentText: Boolean = false,
    val shareRecentImages: Boolean = false,
    val recentHistoryLimit: Int = 1,
    val requireActionPhrase: Boolean = false,
    val protectChatGptComposer: Boolean = true,
    val actionPhrase: ActionPhrase = ActionPhrase.TAKE_ACTION,
    val customActionPhrase: String = "",
) {
    val activationPhrase: String
        get() = if (actionPhrase == ActionPhrase.CUSTOM) {
            customActionPhrase.trim().takeIf { it.any(Char::isLetterOrDigit) } ?: ActionPhrase.TAKE_ACTION.label
        } else actionPhrase.label

    fun requiresPhrase(inAssistantChat: Boolean) = requireActionPhrase || (protectChatGptComposer && inAssistantChat)

    fun routingInput(transcript: String, inAssistantChat: Boolean): String? {
        if (!enabled || transcript.isBlank()) return null
        val addressed = CommandPhrases.addressedCommand(transcript, activationPhrase)
        return addressed ?: transcript.takeUnless { requiresPhrase(inAssistantChat) }
    }

    val sharesRecentHistory get() = enabled && (shareRecentText || shareRecentImages)

    fun allows(action: InstantAction): Boolean = enabled && action.hasDirectIntegration && action.id !in disabledActions

    fun allowsDirectRun(action: InstantAction): Boolean = allows(action) && actionPreferences[action.id].isNullOrBlank()

    fun setActionPreference(action: InstantAction, value: String): InstantActionsSettings {
        val preference = value.trim().take(MAX_ACTION_PREFERENCE_LENGTH)
        return copy(actionPreferences = if (preference.isEmpty()) actionPreferences - action.id
            else actionPreferences + (action.id to preference))
    }

    fun actionChoiceDescription(action: InstantAction): String =
        actionPreferences[action.id]?.takeIf(String::isNotBlank)?.let { "${action.decisionDescription}\n\nUser preferences:\n$it" }
            ?: action.decisionDescription

    fun destinationChoiceDescription(domain: ActionDomain): String = buildString {
        append(domain.decisionDescription)
        for (action in InstantAction.entries) {
            if (action.domain != domain || !allows(action)) continue
            val preference = actionPreferences[action.id]?.takeIf(String::isNotBlank) ?: continue
            append("\n\nUser preferences for ${action.id}:\n")
            append(preference)
        }
    }

    fun setActionEnabled(action: InstantAction, enabled: Boolean): InstantActionsSettings =
        setActionsEnabled(listOf(action), enabled)

    fun setGroupEnabled(group: ActionDomain, enabled: Boolean): InstantActionsSettings =
        setActionsEnabled(InstantAction.entries.filter { it.domain == group && it.hasDirectIntegration }, enabled)

    private fun setActionsEnabled(actions: Iterable<InstantAction>, enabled: Boolean): InstantActionsSettings {
        val ids = actions.map(InstantAction::id)
        return copy(disabledActions = if (enabled) disabledActions - ids else disabledActions + ids)
    }
    companion object {
        const val LIVE_MODEL = "openai-live-transcribe"
        const val MAX_ACTION_PREFERENCE_LENGTH = 1_000
        val RECENT_HISTORY_RANGE = 1..5
    }
}

@Serializable
data class DictationSettings(
    val enabled: Boolean = true,
    val liveTranscription: Boolean = false,
    val volumeEnabled: Boolean = false,
    val singleTap: Boolean = false,
    val foregroundMedia: Boolean = true,
    val selectedOnly: Boolean = false,
    val volumeRules: Map<String, VolumeAction> = emptyMap(),
    val autoSend: Boolean = true,
    val autoSendSeconds: Int = DEFAULT_AUTO_SEND_SECONDS,
    val sendRules: Map<String, Boolean> = emptyMap(),
    val sendWithEnter: Set<String> = emptySet(),
    val minimizeKeyboard: Boolean = true,
    val alwaysCopy: Boolean = false,
    val launchShortcut: Boolean = false,
    val imageLimit: Int = 5,
    val imageButtonSource: String = "continue",
    val hiddenImageSources: Set<String> = setOf("recent", "screenshots", "clipboard-only"),
    val history: Boolean = true,
    val saveAudio: Boolean = true,
    val savePasteFailureScreenshots: Boolean = false,
    val skipSilence: Boolean = true,
    val vocabulary: String = "",
    val language: String = "",
    val popupStyle: PopupStyle = PopupStyle.BAR,
    val dockSizePercent: Int = 125,
    val showCloseButton: Boolean = false,
    val preserveCallVolume: Boolean = true,
    val useGroqForFiles: Boolean = false,
    val selectedFileModel: String? = null,
    val savedFileModels: List<SavedFileModel> = emptyList(),
    val liveReplaySpeed: Int = 1,
    val prompts: List<DictationPrompt> = suggestedDictationPrompts,
    val promptAssignments: Map<String, PromptAssignment> = emptyMap(),
) {
    val fileModelId get() = selectedFileModel ?: if (useGroqForFiles) GROQ_FILE_MODEL else CONFIGURED_FILE_MODEL

    fun selectFileModel(id: String) = copy(selectedFileModel = id, useGroqForFiles = id == GROQ_FILE_MODEL)

    fun volumeAction(
        packageName: String?, callAudioActive: Boolean = false,
        panelVisible: Boolean = false, recording: Boolean = false,
    ): VolumeAction {
        if (!enabled || !volumeEnabled || (panelVisible && !recording)) return VolumeAction.LOWER_VOLUME
        val configured = volumeRules[packageName]
        if (configured == null && selectedOnly) return VolumeAction.LOWER_VOLUME
        if (callAudioActive && (preserveCallVolume || configured == VolumeAction.LOWER_VOLUME_DURING_CALL)) {
            return VolumeAction.LOWER_VOLUME
        }
        return when (configured) {
            VolumeAction.TAP, VolumeAction.HOLD, VolumeAction.LOWER_VOLUME -> configured
            else -> if (singleTap) VolumeAction.TAP else VolumeAction.HOLD
        }
    }

    fun sendInto(packageName: String, popupOverride: Boolean? = null) =
        popupOverride ?: sendRules[packageName] ?: autoSend

    fun cleanupFor(packageName: String?): Pair<DictationPrompt, CleanupMode>? {
        val assignment = promptAssignments[packageName] ?: return null
        val prompt = prompts.find { it.id == assignment.promptId } ?: return null
        return prompt to assignment.mode
    }

    fun removePrompt(id: String) = copy(prompts = prompts.filterNot { it.id == id },
        promptAssignments = promptAssignments.filterValues { it.promptId != id })

    companion object {
        const val CONFIGURED_FILE_MODEL = "configured"
        const val GROQ_FILE_MODEL = "groq-turbo"
        const val GPT_FILE_MODEL = "openai-gpt-transcribe"
        val DOCK_SIZE_RANGE = 90..150
        const val DEFAULT_AUTO_SEND_SECONDS = 300
        val AUTO_SEND_SECONDS_RANGE = 0..86_400
    }
}

@Serializable
data class ModsConfig(
    val format: String = "dovies-android-mods",
    val schemaVersion: Int = 1,
    val dictation: DictationSettings = DictationSettings(),
    val instantActions: InstantActionsSettings = InstantActionsSettings(),
    val rotationEnabled: Boolean = false,
    val rotationApps: Set<String> = emptySet(),
    val screenTimeEnabled: Boolean = false,
    val screenTimeMinutes: Map<String, Int> = mapOf(INSTAGRAM_PACKAGE to 20),
    val brightnessEnabled: Boolean = true,
    val tailscale: TailSettings = TailSettings(),
    val recoveryEnabled: Boolean = false,
    val phoneControlEnabled: Boolean = false,
    val obsidianEnabled: Boolean = true,
    val busReminderEnabled: Boolean = true,
    val keyboardTools: Boolean = true,
    val keyboardNumbers: Boolean = true,
    val keyboardHaptics: Boolean = true,
    val keyboardCapitalization: Boolean = true,
    val clipboardEnabled: Boolean = true,
    val clipboardRetention: ClipboardRetention = ClipboardRetention(),
    val ocr: OcrSettings = OcrSettings(),
    val recoveryAutoStartShizuku: Boolean = false,
    val recoveryAutoStartTermux: Boolean = false,
    val flashlightEnabled: Boolean = false,
    val flashlightSeconds: Int = 60,
    val headphonesEnabled: Boolean = false,
    val remoteSendEnabled: Boolean = false,
    val remoteSendPresentation: RemoteSendPresentation = RemoteSendPresentation(),
    val bluetoothHandoffEnabled: Boolean = false,
    val homeWifiHandoffEnabled: Boolean = false,
    val homeWifiSsid: String = "",
    val linkRouting: LinkRouting = LinkRouting(),
    val smartDndEnabled: Boolean = false,
    val routinesEnabled: Boolean = true,
    val nfcActionsEnabled: Boolean = false,
    val notifications: NotificationSettings = NotificationSettings(),
    val catalogProfiles: Map<String, CatalogProfile> = emptyMap(),
    val favoriteModIds: Set<String> = emptySet(),
    val appearance: String = "system",
    val modelPreferences: Map<String, String> = emptyMap(),
) {
    fun enabled(mod: ModId) = when (mod) {
        ModId.DICTATION -> dictation.enabled
        ModId.INSTANT_ACTIONS -> instantActions.enabled
        ModId.ROTATION -> rotationEnabled
        ModId.SCREEN_TIME -> screenTimeEnabled
        ModId.BRIGHTNESS -> brightnessEnabled
        ModId.TAILSCALE -> tailscale.enabled
        ModId.RECOVERY -> recoveryEnabled
        ModId.PHONE_CONTROL -> phoneControlEnabled
        ModId.OBSIDIAN -> obsidianEnabled
        ModId.BUS_REMINDER -> busReminderEnabled
        ModId.KEYBOARD -> keyboardTools
        ModId.CLIPBOARD -> clipboardEnabled
        ModId.FLASHLIGHT -> flashlightEnabled
        ModId.HEADPHONES -> headphonesEnabled
        ModId.REMOTE_SEND -> remoteSendEnabled
        ModId.BLUETOOTH_HANDOFF -> bluetoothHandoffEnabled
        ModId.HOME_WIFI_HANDOFF -> homeWifiHandoffEnabled
        ModId.LINK_OPENING -> linkRouting.enabled
        ModId.SMART_DND -> smartDndEnabled
        ModId.ROUTINES -> routinesEnabled
        ModId.NFC_ACTIONS -> nfcActionsEnabled
        ModId.NOTIFICATION_MANAGER -> notifications.enabled
    }

    fun setEnabled(mod: ModId, enabled: Boolean) = when (mod) {
        ModId.DICTATION -> copy(dictation = dictation.copy(enabled = enabled))
        ModId.INSTANT_ACTIONS -> copy(instantActions = instantActions.copy(enabled = enabled))
        ModId.ROTATION -> copy(rotationEnabled = enabled)
        ModId.SCREEN_TIME -> copy(screenTimeEnabled = enabled)
        ModId.BRIGHTNESS -> copy(brightnessEnabled = enabled)
        ModId.TAILSCALE -> copy(tailscale = tailscale.copy(enabled = enabled))
        ModId.RECOVERY -> copy(recoveryEnabled = enabled)
        ModId.PHONE_CONTROL -> copy(phoneControlEnabled = enabled)
        ModId.OBSIDIAN -> copy(obsidianEnabled = enabled)
        ModId.BUS_REMINDER -> copy(busReminderEnabled = enabled)
        ModId.KEYBOARD -> copy(keyboardTools = enabled)
        ModId.CLIPBOARD -> copy(clipboardEnabled = enabled)
        ModId.FLASHLIGHT -> copy(flashlightEnabled = enabled)
        ModId.HEADPHONES -> copy(headphonesEnabled = enabled)
        ModId.REMOTE_SEND -> copy(remoteSendEnabled = enabled)
        ModId.BLUETOOTH_HANDOFF -> copy(bluetoothHandoffEnabled = enabled)
        ModId.HOME_WIFI_HANDOFF -> copy(homeWifiHandoffEnabled = enabled)
        ModId.LINK_OPENING -> copy(linkRouting = linkRouting.copy(enabled = enabled))
        ModId.SMART_DND -> copy(smartDndEnabled = enabled)
        ModId.ROUTINES -> copy(routinesEnabled = enabled)
        ModId.NFC_ACTIONS -> copy(nfcActionsEnabled = enabled)
        ModId.NOTIFICATION_MANAGER -> copy(notifications = notifications.copy(enabled = enabled))
    }

    fun checked(): ModsConfig {
        require(format == "dovies-android-mods" && schemaVersion == 1) { "Unsupported settings version" }
        checkCatalog()
        notifications.checkValid()
        require(screenTimeMinutes.size <= 100 && screenTimeMinutes.all { (app, minutes) ->
            app.length in 3..255 && app.all { it.isLetterOrDigit() || it == '.' || it == '_' } && minutes in 1..1440
        }) { "Invalid daily screen time limit" }
        require(catalogProfiles.size <= 12)
        catalogProfiles.forEach { (name, profile) ->
            require(name.length in 1..40 && name.isNotBlank() && name.none { it.isISOControl() })
            profile.restore(this).checkCatalog()
        }
        require(tailscale.minutes in 1..10_080)
        linkRouting.check()
        require(flashlightSeconds in FLASHLIGHT_RANGE)
        require(homeWifiSsid.encodeToByteArray().size <= 32)
        require(dictation.imageLimit in 1..30 && dictation.autoSendSeconds in DictationSettings.AUTO_SEND_SECONDS_RANGE)
        require(dictation.vocabulary.length <= 16_000)
        require(dictation.prompts.map { it.id }.distinct().size == dictation.prompts.size)
        require(dictation.prompts.all {
            it.id.isNotBlank() && it.name.isNotBlank() && it.name.length <= 80 &&
                it.instructions.isNotBlank() && it.instructions.length <= 4_000
        })
        require(dictation.liveReplaySpeed in 1..2)
        require(dictation.dockSizePercent in DictationSettings.DOCK_SIZE_RANGE)
        require(instantActions.vault.length <= 200)
        require(instantActions.recentHistoryLimit in InstantActionsSettings.RECENT_HISTORY_RANGE)
        require(instantActions.actionPreferences.values.all { it.length <= InstantActionsSettings.MAX_ACTION_PREFERENCE_LENGTH })
        require(instantActions.resolver.model.isNotBlank() && instantActions.resolver.model.length <= 150 &&
            instantActions.resolver.model.none { it.isISOControl() })
        return this
    }

    companion object {
        val FLASHLIGHT_RANGE = 5..3_600
        val json = Json { encodeDefaults = true; ignoreUnknownKeys = true }

        fun decode(source: String): ModsConfig {
            val root = json.parseToJsonElement(source).jsonObject
            val dictation = root["dictation"] as? JsonObject
            val minutes = (dictation?.get("autoSendMinutes") as? JsonPrimitive)?.intOrNull
            val migrated = if (dictation != null && "autoSendSeconds" !in dictation && minutes != null) {
                require(minutes in 0..1440)
                JsonObject(root + ("dictation" to JsonObject(dictation + ("autoSendSeconds" to JsonPrimitive(minutes * 60)))))
            } else root
            return json.decodeFromJsonElement(serializer(), migrated).checked()
        }
    }
}

/** Compile subscriptions when configuration changes. Dispatch consults only matching subscriptions. */
class EventIndex<T : Any, H>(subscriptions: Iterable<Pair<T, H>>) {
    private val byType = subscriptions.groupBy({ it.first }, { it.second })

    fun listeners(event: T): List<H> = byType[event].orEmpty()

    val eventTypes: Set<T> get() = byType.keys
}
