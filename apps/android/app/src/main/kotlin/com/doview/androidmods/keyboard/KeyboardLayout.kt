package com.doview.androidmods.keyboard

import android.text.InputType.*
import android.view.inputmethod.EditorInfo

internal enum class Layer { LETTERS, SYMBOLS, MORE, EMOJI, PAD }

internal class KeyboardLayout(val type: Int, options: Int) {
    private val kind = type and TYPE_MASK_CLASS
    private val variant = type and TYPE_MASK_VARIATION
    val sensitive = kind == TYPE_NULL || options and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0 ||
        (kind == TYPE_CLASS_NUMBER && variant == TYPE_NUMBER_VARIATION_PASSWORD) ||
        (kind == TYPE_CLASS_TEXT && variant in setOf(TYPE_TEXT_VARIATION_PASSWORD,
            TYPE_TEXT_VARIATION_WEB_PASSWORD, TYPE_TEXT_VARIATION_VISIBLE_PASSWORD))
    val email = kind == TYPE_CLASS_TEXT && variant in setOf(TYPE_TEXT_VARIATION_EMAIL_ADDRESS, TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS)
    val url = kind == TYPE_CLASS_TEXT && variant == TYPE_TEXT_VARIATION_URI
    val numeric = kind == TYPE_CLASS_NUMBER || kind == TYPE_CLASS_PHONE || kind == TYPE_CLASS_DATETIME
    val initial = if (numeric) Layer.PAD else Layer.LETTERS
    val capMode = if (sensitive || email || url || kind != TYPE_CLASS_TEXT) 0
        else type and (TYPE_TEXT_FLAG_CAP_CHARACTERS or TYPE_TEXT_FLAG_CAP_WORDS or TYPE_TEXT_FLAG_CAP_SENTENCES)
    val action = if (options and EditorInfo.IME_FLAG_NO_ENTER_ACTION != 0) 0 else options and EditorInfo.IME_MASK_ACTION
    val enter = when (action) {
        EditorInfo.IME_ACTION_NEXT -> "Next"
        EditorInfo.IME_ACTION_PREVIOUS -> "Prev"
        EditorInfo.IME_ACTION_SEND -> "Send"
        EditorInfo.IME_ACTION_GO -> "Go"
        EditorInfo.IME_ACTION_SEARCH -> "Search"
        EditorInfo.IME_ACTION_DONE -> "Done"
        else -> "↵"
    }
    val padSymbols get() = when (kind) {
        TYPE_CLASS_PHONE -> listOf("+", "*", "#")
        TYPE_CLASS_DATETIME -> listOf("/", ":", "-")
        else -> listOfNotNull("-".takeIf { type and TYPE_NUMBER_FLAG_SIGNED != 0 },
            ".".takeIf { type and TYPE_NUMBER_FLAG_DECIMAL != 0 })
    }
}
