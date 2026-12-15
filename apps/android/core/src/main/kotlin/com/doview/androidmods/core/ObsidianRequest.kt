package com.doview.androidmods.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class ObsidianRequest(
    val vault: String = "",
    val note: String = "",
    val text: String = "",
) {
    companion object {
        fun decode(value: String): ObsidianRequest? {
            if (value.length > 3000) return null
            val parsed = runCatching { Json.decodeFromString<ObsidianRequest>(value) }.getOrNull() ?: return null
            return parsed.copy(vault = parsed.vault.trim(), note = parsed.note.trim(), text = parsed.text.trim())
                .takeIf { it.vault.length <= 200 && it.note.length <= 500 && it.text.length <= 2600 }
        }
    }
}
