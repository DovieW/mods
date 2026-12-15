package com.doview.androidmods.history

import com.doview.androidmods.core.InstantAction

internal const val ACTION_DISPATCHED = "Action dispatched"

internal fun DictationRunEntry.actionHistoryLabel(): String = when (outcome) {
    "Dictated", "Insertion unavailable" -> "Dictation"
    "Awaiting clarification" -> "Clarification"
    "Canceled", "Canceled by voice" -> "Canceled"
    "AI answered" -> "Ask AI"
    else -> when (val id = recordedActionId()) {
        "open_todoist" -> "Open Todoist"
        "chatgpt_search" -> "ChatGPT Search"
        else -> InstantAction.entries.firstOrNull { it.id == id }?.title ?: "No action"
    }
}

private fun DictationRunEntry.recordedActionId(): String? {
    val events = try {
        steps()
    } catch (_: IllegalArgumentException) {
        return null
    }
    val dispatched = events.indexOfLast { it.name == ACTION_DISPATCHED }
    if (dispatched < 0) return null
    return events[dispatched].actionId ?: events.subList(0, dispatched).asReversed()
        .takeWhile { it.name != ACTION_DISPATCHED }
        .firstOrNull { it.name == "Action selected" || it.name == "Exact device command" }
        ?.detail?.substringBefore(" · ")
}
