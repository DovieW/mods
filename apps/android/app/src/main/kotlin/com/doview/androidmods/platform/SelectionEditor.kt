package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.text.InputType
import android.text.Spanned
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputConnection
import androidx.annotation.RequiresApi
import kotlinx.coroutines.delay

internal class Highlight private constructor(val draft: String, val start: Int, val end: Int) {
    val text get() = draft.substring(start, end)
    fun matches(current: String, from: Int, to: Int) =
        current == draft && minOf(from, to) == start && maxOf(from, to) == end
    fun replaced(with: String) = draft.replaceRange(start, end, with)

    companion object {
        fun capture(draft: String, from: Int, to: Int): Highlight? {
            val start = minOf(from, to)
            val end = maxOf(from, to)
            if (start < 0 || end > draft.length || start == end) return null
            return Highlight(draft, start, end)
        }
    }
}

internal class SelectionEditor(private val service: AccessibilityService, private val composer: Composer) {
    class Snapshot(val target: Destination, val field: AccessibilityNodeInfo, val highlight: Highlight)

    private fun focused(target: Destination): AccessibilityNodeInfo? {
        val root = composer.root() ?: return null
        if (root.packageName?.toString() != target.packageName || root.windowId != target.windowId) return null
        return root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf {
            it.refresh() && it.isFocused && it.windowId == target.windowId && it.packageName == root.packageName &&
                it.isEditable && it.isEnabled && it.isVisibleToUser && !it.isPassword && !it.isShowingHintText
        }
    }

    fun capture(target: Destination?): Snapshot? {
        if (target == null || Build.VERSION.SDK_INT < 33) return null
        val field = focused(target) ?: return null
        if (field.textSelectionStart == field.textSelectionEnd) return null
        val range = Highlight.capture(field.text?.toString() ?: return null, field.textSelectionStart, field.textSelectionEnd)
        return range?.let { Snapshot(target, field, it) }
    }

    @RequiresApi(33)
    private fun connection(snapshot: Snapshot): android.accessibilityservice.InputMethod.AccessibilityInputConnection? {
        val field = focused(snapshot.target) ?: return null
        val range = snapshot.highlight
        if (field != snapshot.field || !range.matches(field.text?.toString().orEmpty(), field.textSelectionStart, field.textSelectionEnd)) return null
        val ime = service.inputMethod ?: return null
        val info = ime.currentInputEditorInfo ?: return null
        val type = info.inputType and (InputType.TYPE_MASK_CLASS or InputType.TYPE_MASK_VARIATION)
        if (info.packageName != snapshot.target.packageName || info.inputType == InputType.TYPE_NULL ||
            type in passwordTypes) return null
        val input = ime.currentInputConnection ?: return null
        val selection = input.getSurroundingText(0, 0, InputConnection.GET_TEXT_WITH_STYLES) ?: return null
        val from = minOf(selection.selectionStart, selection.selectionEnd)
        val to = maxOf(selection.selectionStart, selection.selectionEnd)
        val text = selection.text
        if (from < 0 || to > text.length || text.subSequence(from, to).toString() != range.text ||
            (selection.offset >= 0 && selection.offset + from != range.start)) return null
        if (text is Spanned && text.getSpans(0, text.length, Any::class.java).any {
                text.getSpanFlags(it) and Spanned.SPAN_COMPOSING != 0
            }) return null
        return input
    }

    fun available(snapshot: Snapshot) = Build.VERSION.SDK_INT >= 33 && connection(snapshot) != null

    enum class Result { CHANGED_SELECTION, CONFIRMED, UNCONFIRMED }

    suspend fun replace(snapshot: Snapshot, replacement: String): Result {
        if (Build.VERSION.SDK_INT < 33) return Result.CHANGED_SELECTION
        val input = connection(snapshot) ?: return Result.CHANGED_SELECTION
        if (replacement == snapshot.highlight.text) return Result.CONFIRMED
        val expected = snapshot.highlight.replaced(replacement)
        input.commitText(replacement, 1, null)
        repeat(12) {
            delay(75)
            val field = focused(snapshot.target)
            if (field == snapshot.field && field.text?.toString() == expected) return Result.CONFIRMED
        }
        return Result.UNCONFIRMED
    }

    private companion object {
        val passwordTypes = setOf(
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD,
        )
    }
}
