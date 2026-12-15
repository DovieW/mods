package com.doview.androidmods.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// Read the old on-disk JetPref values without loading the keyboard or rewriting its settings.
object LegacySettings {
    fun read(lines: Sequence<String>): Map<String, String> = lines.mapNotNull { line ->
        val parts = line.split(';', limit = 3)
        if (parts.size != 3 || parts[1].isBlank()) return@mapNotNull null
        val value = if (parts[0] == "s") runCatching {
            Json.parseToJsonElement(parts[2]).jsonPrimitive.content
        }.getOrNull() else parts[2]
        value?.let { parts[1] to it }
    }.toMap()

    fun config(values: Map<String, String>): ModsConfig {
        fun flag(key: String, default: Boolean) = values[key]?.toBooleanStrictOrNull() ?: default
        fun count(key: String, default: Int, range: IntRange) =
            values[key]?.toIntOrNull()?.coerceIn(range) ?: default

        val volume = rules(values["dictate__volume_down_shortcut_app_rules"]).mapNotNull { (id, v) ->
            val action = v.booleanOrNull?.let { if (it) VolumeAction.DEFAULT else VolumeAction.LOWER_VOLUME }
                ?: VolumeAction.entries.firstOrNull { it.name == v.content }
            action?.let { id to it }
        }.toMap()
        val send = rules(values["dictate__auto_enter_rules"]).mapNotNull { (id, v) ->
            v.booleanOrNull?.let { id to it }
        }.toMap()
        return ModsConfig(
            dictation = DictationSettings(
                volumeEnabled = flag("dictate__volume_down_shortcut_enabled", false),
                singleTap = flag("dictate__volume_down_shortcut_single_tap", false),
                foregroundMedia = flag("dictate__volume_down_follows_foreground_media", true),
                selectedOnly = flag("dictate__volume_down_shortcut_only_selected_apps", false),
                volumeRules = volume,
                autoSend = flag("dictate__auto_enter", true),
                autoSendSeconds = count("dictate__auto_enter_pause_minutes", 5, 0..1440) * 60,
                sendRules = send,
                minimizeKeyboard = flag("dictate__minimize_keyboard_during_dictation", true),
                alwaysCopy = flag("dictate__floating_button_copy_to_clipboard", false),
                launchShortcut = flag("mods__dictation_from_launcher", false),
                imageLimit = count("dictate__overlay_clipboard_image_limit", 5, 1..30),
                history = flag("dictate__history_enabled", true),
                saveAudio = flag("dictate__history_audio_retention", true),
                skipSilence = flag("dictate__skip_silent_recordings", true),
                vocabulary = values["dictate__custom_words"].orEmpty().take(16_000),
            ),
            rotationEnabled = flag("mods__app_rotation_enabled", false),
            rotationApps = values["mods__rotation_app_packages"].orEmpty().split('\n', ',')
                .map(String::trim).filter(String::isNotEmpty).toSet(),
            recoveryEnabled = flag("mods__recovery_reminders", false),
        )
    }

    fun provider(values: Map<String, String>): LegacyProvider? = runCatching {
        val id = values["dictate__transcription_provider_id"] ?: "openai"
        require(id == "openai" || id == "custom" || id.startsWith("custom:"))
        val account = values["dictate__provider_accounts"]?.let { Json.parseToJsonElement(it).jsonObject }
            ?.get("accounts")?.jsonObject?.get(id)?.jsonObject
        fun field(name: String) = account?.get(name)?.jsonPrimitive?.contentOrNull.orEmpty()
        LegacyProvider(
            endpoint = field("customBaseUrl").ifEmpty {
                if (id == "openai") "https://api.openai.com/v1" else values["dictate__custom_base_url"].orEmpty()
            },
            model = field("transcriptionModel").ifEmpty {
                values["dictate__transcription_model"] ?: "gpt-4o-mini-transcribe"
            },
            token = field("apiKey").ifEmpty { values["dictate__api_key"].orEmpty() },
        )
    }.getOrNull()

    private fun rules(raw: String?): Map<String, JsonPrimitive> = runCatching {
        if (raw == null) return emptyMap()
        Json.parseToJsonElement(raw).jsonObject["overrides"]?.jsonObject.orEmpty()
            .mapNotNull { (key, value) -> (value as? JsonPrimitive)?.let { key to it } }
            .toMap()
    }.getOrDefault(emptyMap())
}

data class LegacyProvider(val endpoint: String, val model: String, val token: String)
