package com.doview.androidmods.core

import kotlinx.serialization.Serializable

@Serializable
data class DictationPrompt(val id: String, val name: String, val instructions: String)

@Serializable
enum class CleanupMode(val label: String) {
    AUTOMATIC("Apply automatically"), PREVIEW("Preview before inserting"),
}

@Serializable
data class PromptAssignment(val promptId: String, val mode: CleanupMode)

val suggestedDictationPrompts = listOf(
    DictationPrompt("chat", "Chat message",
        "Make this sound natural in chat. Keep my tone, meaning, and facts. Fix punctuation and remove accidental repetition."),
    DictationPrompt("email", "Email",
        "Turn this into a clear, concise email. Preserve names, dates, requests, and any greeting or sign-off I dictated."),
    DictationPrompt("note", "Obsidian note",
        "Format this as a readable Markdown note. Use headings or bullets where helpful and preserve links and quotations."),
    DictationPrompt("task", "Task",
        "Extract a short task title and any details I stated. Include deadlines and owners only when I specified them."),
    DictationPrompt("code", "Coding prompt",
        "Organize this into a clear coding request. Preserve paths, commands, identifiers, and requirements exactly. Keep uncertainties explicit."),
)
