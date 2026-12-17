package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import com.doview.androidmods.keyboard.ModsKeyboard
import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.os.SystemClock
import android.graphics.Rect
import android.os.Bundle
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.EditorInfo
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal data class Destination(val packageName: String, val windowId: Int)

private val googleMessagesSendLabels = setOf(
    "send message", "send encrypted message", "send sms", "send mms", "send satellite message",
)
private val googleMessagesSendWithProfile = Regex("send (?:encrypted )?message as .+ with profile photo")

internal fun isGoogleMessagesSendLabel(value: CharSequence?): Boolean {
    val label = value?.toString()?.trim()?.lowercase() ?: return false
    return label in googleMessagesSendLabels || googleMessagesSendWithProfile.matches(label)
}

internal class Composer(private val service: AccessibilityService) {
    class SelectedDraft(val field: AccessibilityNodeInfo, val text: String)

    private val clipboard get() = service.getSystemService(ClipboardManager::class.java)
    private val learnedSend by lazy { service.getSharedPreferences("composer-send-controls", 0) }
    private val keyboardLock = Mutex()

    fun appWindow(): AccessibilityWindowInfo? = if (!service.screenAllowed()) null else service.windows.firstOrNull {
        it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.isFocused
    } ?: service.windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.isActive }

    fun root(): AccessibilityNodeInfo? = if (!service.screenAllowed()) null else appWindow()?.root
        ?: service.rootInActiveWindow?.takeUnless { it.packageName == service.packageName }

    fun destination(): Destination? = root()?.let {
        Destination(it.packageName?.toString() ?: return null, it.windowId)
    }

    fun passwordFocused(): Boolean = !service.screenAllowed() || root()?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.isPassword == true

    private fun matches(target: Destination) = destination() == target

    private fun editable(node: AccessibilityNodeInfo) =
        node.isEditable && node.isEnabled && node.isVisibleToUser && !node.isPassword

    private fun editor(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (focused?.isPassword == true) return null
        fun eligible(node: AccessibilityNodeInfo) =
            node.packageName == root.packageName && node.windowId == root.windowId && editable(node)
        return findInsertionEditor(
            packageName = root.packageName?.toString() ?: return null,
            focused = focused?.takeIf(::eligible),
            byId = { root.findAccessibilityNodeInfosByViewId(it).filter(::eligible) },
            candidates = { nodes(root).filter(::eligible) },
            resourceId = { it.viewIdResourceName },
        )
    }

    private fun refreshedEditor(): AccessibilityNodeInfo? =
        root()?.let(::editor)?.takeIf { it.refresh() && editable(it) }

    private suspend fun awaitInsertionEditor(
        target: Destination, observe: ((String, String?) -> Unit)?,
    ): AccessibilityNodeInfo? {
        for (attempt in 0..3) {
            val root = root() ?: return null
            if (root.packageName?.toString() != target.packageName || root.windowId != target.windowId) return null
            if (root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.isPassword == true) return null
            if (attempt > 0 && Build.VERSION.SDK_INT >= 33) service.clearCachedSubtree(root)
            editor(root)?.takeIf { it.refresh() && editable(it) }?.let { return it }
            if (attempt == 0) observe?.invoke("Editor lookup retried", "Waiting for an editor in the original window")
            if (attempt < 3) delay(80L shl attempt)
        }
        return null
    }

    fun overlayAnchor(target: Destination?): Rect? {
        if (target == null) return null
        val field = root()?.let(::editor) ?: return null
        if (field.packageName?.toString() != target.packageName || field.windowId != target.windowId) return null
        return Rect().also(field::getBoundsInScreen).takeUnless { it.isEmpty }
    }

    private fun keyboardVisible() = service.windows.any {
        it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD && !Rect().also(it::getBoundsInScreen).isEmpty
    }

    fun dismissVisibleKeyboard(target: Destination?): Boolean {
        if (target == null || !keyboardVisible() || !matches(target)) return false
        return service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
    }

    suspend inline fun <T> withKeyboardPreserved(preserve: Boolean = true, block: (allowFocus: Boolean) -> T): T {
        if (!preserve) return block(true)
        return keyboardLock.withLock {
            if (keyboardVisible()) return@withLock block(true)
            val controller = service.softKeyboardController
            val previous = controller.showMode
            val hidden = AccessibilityService.SHOW_MODE_HIDDEN
            if (previous == hidden) return@withLock block(true)
            if (!controller.setShowMode(hidden)) return@withLock block(false)
            try {
                // Let the input-method service observe the setting before changing window or editor focus.
                delay(32)
                block(true).also { delay(64) }
            } finally {
                if (controller.showMode == hidden) controller.setShowMode(previous)
            }
        }
    }

    suspend fun pasteText(target: Destination, text: String, observe: (String, String?) -> Unit): Boolean =
        insert(target, text, send = false, alwaysCopy = false, copyOnFailure = false, preserveKeyboard = true, observe = observe)

    suspend fun selectAll(target: Destination?): SelectedDraft? {
        if (target == null || !matches(target) || passwordFocused()) return null
        val field = refreshedEditor() ?: return null
        val draft = editorText(field).takeIf { it.isNotEmpty() } ?: return null
        val selected = SelectedDraft(field, draft)

        fun currentField() = refreshedEditor()?.takeIf {
            matches(target) && it == selected.field && editorText(it) == selected.text
        }

        suspend fun confirm(): Boolean {
            repeat(5) {
                val current = currentField() ?: return false
                if (isAllSelected(current, draft.length)) return true
                delay(35)
            }
            return false
        }

        if (isAllSelected(field, draft.length) ||
            (setSelection(field, 0, draft.length) && confirm())
        ) return selected

        if (!field.isFocused && field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) delay(75)
        val current = currentField() ?: return null
        if (Build.VERSION.SDK_INT >= 33 && current.isFocused) {
            val ime = service.inputMethod
            if (ime?.currentInputEditorInfo?.packageName == target.packageName) {
                ime.currentInputConnection?.let {
                    it.setSelection(0, draft.length)
                    if (confirm()) return selected
                }
            }
        }
        return selected.takeIf { setSelection(current, 0, draft.length) && confirm() }
    }

    fun clearSelection(target: Destination?, selected: SelectedDraft) {
        if (target == null || !matches(target) || passwordFocused()) return
        val field = refreshedEditor() ?: return
        if (field == selected.field && editorText(field) == selected.text && isAllSelected(field, selected.text.length)) {
            setSelection(field, selected.text.length, selected.text.length)
        }
    }

    suspend fun insert(
        target: Destination?, text: String, send: Boolean, alwaysCopy: Boolean, copyOnFailure: Boolean = true,
        replace: SelectedDraft? = null, sendWithEnter: Boolean = false,
        preserveKeyboard: Boolean = false,
        observe: ((String, String?) -> Unit)? = null,
        onAutoSendFailure: ((String) -> Unit)? = null,
    ): Boolean {
        fun unavailable(reason: String): Boolean {
            observe?.invoke("Insertion unavailable", reason)
            if (copyOnFailure) {
                copy(text)
                observe?.invoke("Clipboard fallback", null)
            }
            return false
        }
        fun protectedEditor(): Boolean {
            observe?.invoke("Insertion stopped", "The destination changed or a password field was focused")
            return false
        }
        if (target == null || !matches(target)) return unavailable("Original app or window is unavailable")
        if (passwordFocused()) return protectedEditor()
        fun insertion(field: AccessibilityNodeInfo): Insertion? {
            if (replace != null && (field != replace.field || editorText(field) != replace.text)) return null
            return Insertion(field, text, replaceAll = replace != null)
        }
        val change = withKeyboardPreserved(preserveKeyboard) { allowFocus ->
            if (!matches(target) || passwordFocused()) return protectedEditor()
            val original = awaitInsertionEditor(target, observe)
                ?: return if (!matches(target) || passwordFocused()) protectedEditor() else unavailable("No editable field was found")
            val initial = insertion(original) ?: return unavailable("The selected draft changed")
            if (write(target, initial, observe)) return@withKeyboardPreserved initial
            if (!allowFocus || original.isFocused || !original.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) {
                return unavailable("The editor rejected insertion")
            }
            observe?.invoke("Requested editor focus", null)
            delay(60)
            if (!matches(target) || passwordFocused()) return protectedEditor()
            val focused = refreshedEditor()?.takeIf { sameField(original, it) } ?: return unavailable("The editor changed")
            val updated = insertion(focused) ?: return unavailable("The selected draft changed")
            if (!write(target, updated, observe)) return unavailable("The focused editor rejected insertion")
            updated
        }
        val confirmDeadline = SystemClock.uptimeMillis() + if (target.packageName == CHATGPT) 1_500L else 440L
        var confirmedText: String? = null
        do {
            if (!matches(target) || passwordFocused()) return protectedEditor()
            val field = refreshedEditor()
            if (field != null && sameField(change.field, field) && !field.isShowingHintText) {
                val current = field.text?.toString().orEmpty()
                if ((current != change.before || change.replaceAll) &&
                    (current.trim() == change.after.trim() ||
                        !change.replaceAll && field == change.field && current.contains(text.trim()))
                ) {
                    confirmedText = current
                    break
                }
            }
            delay(60)
        } while (SystemClock.uptimeMillis() < confirmDeadline)
        if (confirmedText != null) observe?.invoke("Text inserted", null)
        else observe?.invoke("Insertion could not be verified", null)
        if (alwaysCopy || (copyOnFailure && confirmedText == null)) {
            copy(text)
            observe?.invoke(if (alwaysCopy) "Copied to clipboard" else "Clipboard fallback", null)
        }
        if (confirmedText != null && send) {
            val attempt = send(target, change.field, confirmedText, sendWithEnter)
            observe?.invoke("Auto Send", attempt.detail)
            val result = if (attempt.state == SendState.REQUESTED && isConversationEditor(target, change.field)) {
                checkDraftAfterSend(target, change.field, confirmedText).also {
                    observe?.invoke("Auto Send check", it.detail)
                }
            } else attempt
            if (result.state == SendState.FAILED) onAutoSendFailure?.invoke(result.detail)
        } else if (send) {
            observe?.invoke("Auto Send", "Skipped because insertion could not be verified")
        }
        return confirmedText != null
    }

    private class Insertion(val field: AccessibilityNodeInfo, text: String, val replaceAll: Boolean) {
        val before = editorText(field)
        private val selectionStart = field.textSelectionStart.takeIf { it in 0..before.length } ?: before.length
        private val selectionEnd = field.textSelectionEnd.takeIf { it in 0..before.length } ?: selectionStart
        private val start = if (replaceAll) 0 else minOf(selectionStart, selectionEnd)
        private val end = if (replaceAll) before.length else maxOf(selectionStart, selectionEnd)
        val inserted = if (start > 0 && !before[start - 1].isWhitespace() && !text.first().isWhitespace()) " $text" else text
        val after = before.replaceRange(start, end, inserted)
        val caret = start + inserted.length
    }

    private fun write(target: Destination, change: Insertion, observe: ((String, String?) -> Unit)?): Boolean {
        val field = change.field
        // A composing region can take priority over the selection for commitText.
        if (change.replaceAll) {
            observe?.invoke("Text write attempted", "Replace selected draft")
            if (setEditorText(change)) return true
        }
        if (field.isFocused && (!change.replaceAll || isAllSelected(field, change.before.length)) &&
            matches(target) && !passwordFocused() && ModsKeyboard.commit(target.packageName, change.inserted)) {
            observe?.invoke("Text write attempted", "Keyboard commitText")
            return true
        }
        if (Build.VERSION.SDK_INT >= 33 && field.isFocused &&
            (!change.replaceAll || isAllSelected(field, change.before.length))
        ) {
            val ime = service.inputMethod
            if (ime?.currentInputEditorInfo?.packageName == target.packageName) {
                ime.currentInputConnection?.let {
                    observe?.invoke("Text write attempted", "Input connection commitText")
                    it.commitText(change.inserted, 1, null)
                    return true
                }
            }
        }
        if (change.replaceAll) return false
        observe?.invoke("Text write attempted", "Accessibility set text")
        return setEditorText(change)
    }

    private fun setEditorText(change: Insertion): Boolean {
        val changed = change.field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, change.after)
        })
        if (changed) setSelection(change.field, change.caret, change.caret)
        return changed
    }

    private fun sameField(expected: AccessibilityNodeInfo, current: AccessibilityNodeInfo): Boolean {
        if (expected == current) return true
        if (expected.windowId != current.windowId || expected.packageName != current.packageName) return false
        val resource = expected.viewIdResourceName
        if (!resource.isNullOrEmpty()) return resource == current.viewIdResourceName
        return expected.className == current.className && Rect.intersects(
            Rect().also(expected::getBoundsInScreen), Rect().also(current::getBoundsInScreen),
        )
    }

    private enum class SendState { REQUESTED, VERIFIED, FAILED, UNVERIFIED }

    private data class SendResult(val state: SendState, val detail: String)

    private fun isConversationEditor(target: Destination, field: AccessibilityNodeInfo): Boolean =
        when (target.packageName) {
            GOOGLE_MESSAGES -> field.viewIdResourceName == GOOGLE_MESSAGES_COMPOSER
            TEAMS -> field.viewIdResourceName == "$TEAMS:id/message_area_edit_text"
            CHATGPT, "com.whatsapp", "com.whatsapp.w4b" -> true
            else -> false
        }

    private suspend fun checkDraftAfterSend(
        target: Destination, expectedEditor: AccessibilityNodeInfo, draft: String,
    ): SendResult {
        val deadline = SystemClock.uptimeMillis() + 900L
        while (true) {
            if (!matches(target) || passwordFocused()) break
            val current = refreshedEditor()?.takeIf { sameField(expectedEditor, it) }
            if (current != null) {
                val text = editorText(current)
                if (text.isBlank()) return SendResult(SendState.VERIFIED, "Draft cleared after Send")
                if (text.trimEnd() != draft.trimEnd()) break
            }
            if (SystemClock.uptimeMillis() >= deadline) {
                if (current != null) return SendResult(SendState.FAILED, "The draft stayed in the composer after Send")
                break
            }
            delay(90)
        }
        return SendResult(SendState.UNVERIFIED, "Could not verify what happened to the draft")
    }

    private suspend fun send(
        target: Destination, expectedEditor: AccessibilityNodeInfo, draft: String, sendWithEnter: Boolean,
    ): SendResult {
        val pkg = target.packageName
        val googleMessagesComposer = pkg == GOOGLE_MESSAGES && isConversationEditor(target, expectedEditor)
        val knownComposer = googleMessagesComposer || pkg == CHATGPT || pkg == TEAMS ||
            pkg == "com.whatsapp" || pkg == "com.whatsapp.w4b"
        val deadline = SystemClock.uptimeMillis() + if (pkg == CHATGPT) 1_800L else 450L
        fun hasDraft(field: AccessibilityNodeInfo) =
            sameField(expectedEditor, field) && field.text?.toString() == draft && !field.isShowingHintText
        fun draftStillPresent() = matches(target) && refreshedEditor()?.let(::hasDraft) == true
        fun noSend(detail: String) = SendResult(
            if (draftStillPresent()) SendState.FAILED else SendState.UNVERIFIED, detail,
        )

        if (sendWithEnter) {
            if (Build.VERSION.SDK_INT >= 33 && draftStillPresent() && refreshedEditor()?.isFocused == true) {
                val ime = service.inputMethod
                if (ime?.currentInputEditorInfo?.packageName == pkg) {
                    val connection = ime.currentInputConnection ?: return noSend("No active input connection")
                    connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER))
                    connection.sendKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER))
                    return SendResult(SendState.REQUESTED, "Enter key requested")
                }
            }
            return noSend("Enter key unavailable without a focused editor")
        }

        fun editorSend(): Boolean {
            if (Build.VERSION.SDK_INT < 33 || !draftStillPresent()) return false
            val ime = service.inputMethod ?: return false
            val info = ime.currentInputEditorInfo?.takeIf { it.packageName == pkg } ?: return false
            val action = info.imeOptions and EditorInfo.IME_MASK_ACTION
            val explicit = info.actionId.takeIf { it != 0 && info.actionLabel?.toString()?.trim()?.lowercase() in SEND_LABELS }
            if (explicit == null && action != EditorInfo.IME_ACTION_SEND &&
                !(pkg == "bitpit.launcher" && action in setOf(EditorInfo.IME_ACTION_SEARCH, EditorInfo.IME_ACTION_GO))
            ) return false
            val connection = ime.currentInputConnection ?: return false
            connection.performEditorAction(explicit ?: action)
            return true
        }

        val keyboardSend = SendResult(SendState.REQUESTED, "Keyboard Send action requested")
        if (!knownComposer && editorSend()) return keyboardSend
        do {
            if (!matches(target) || passwordFocused()) return SendResult(SendState.UNVERIFIED, "Destination changed")
            val field = refreshedEditor()
            if (field != null && !hasDraft(field)) return SendResult(SendState.UNVERIFIED, "Draft changed")
            if (field != null) {
                if (knownComposer) {
                    val button = composerSendButton(field, pkg)
                    // Messages can replace the Send control as the transport changes.
                    if (button?.refresh() == true && button.isVisibleToUser && button.isEnabled &&
                        (!googleMessagesComposer || composerSendButton(field, pkg) == button) &&
                        draftStillPresent()
                    ) {
                        return if (clickVerifiedSendButton(button)) SendResult(SendState.REQUESTED, "App Send button invoked")
                        else if (isConversationEditor(target, field)) SendResult(SendState.REQUESTED, "App Send button reported a rejected click")
                        else noSend("App Send button rejected the click")
                    }
                } else {
                    discoverSend(field, target, draft, ::draftStillPresent)?.let { return it }
                }
            }
            delay(60)
        } while (SystemClock.uptimeMillis() < deadline)

        // Messages can advertise an IME Send action that leaves the draft in place.
        // Prefer its verified composer button and dispatch only one send request.
        if (googleMessagesComposer) return noSend("No verified Google Messages Send button")
        if (editorSend()) return keyboardSend
        val unavailable = noSend("No verified Send target")
        return if (knownComposer) refreshedEditor()?.takeIf(::hasDraft)
            ?.let { discoverSend(it, target, draft, ::draftStillPresent) } ?: unavailable
        else unavailable
    }

    // A learned rule contains resource IDs only, scoped to one editor in one app.
    private suspend fun discoverSend(
        field: AccessibilityNodeInfo, target: Destination, draft: String, draftStillPresent: () -> Boolean,
    ): SendResult? {
        val tree = root()?.takeIf { it.windowId == target.windowId && it.packageName?.toString() == target.packageName }
            ?: return null
        val editorBounds = Rect().also(field::getBoundsInScreen)
        if (editorBounds.isEmpty) return null
        val reach = (96 * service.resources.displayMetrics.density).toInt()
        val nearby = Rect(editorBounds).apply { inset(-reach, -reach) }
        val editorKey = field.viewIdResourceName?.takeIf { it.startsWith("${target.packageName}:id/") }
        val remembered = editorKey?.let { learnedSend.getString(it, null) }

        fun isSendButton(node: AccessibilityNodeInfo): Boolean {
            if (node == field || node.windowId != field.windowId || node.packageName?.toString() != target.packageName ||
                !node.isVisibleToUser || !node.isEnabled || !node.isClickable || node.isEditable
            ) return false
            val role = node.className?.toString()?.substringAfterLast('.')
            val id = node.viewIdResourceName?.substringAfterLast('/')
            if (role != "Button" && role != "ImageButton" && id !in SEND_IDS) return false
            val description = node.contentDescription?.toString()?.trim()?.lowercase()
            val label = node.text?.toString()?.trim()?.lowercase()
            if (description !in SEND_LABELS && label !in SEND_LABELS) return false
            val bounds = Rect().also(node::getBoundsInScreen)
            return !bounds.isEmpty && bounds.width() <= reach && bounds.height() <= reach && Rect.intersects(nearby, bounds)
        }

        val cachedButton = remembered?.let { id ->
            tree.findAccessibilityNodeInfosByViewId(id).filter(::isSendButton).singleOrNull()
        }
        if (remembered != null && cachedButton == null) learnedSend.edit().remove(editorKey).apply()
        val button = cachedButton ?: run {
            val snapshot = nodes(tree).toList()
            if (snapshot.any { it != field && editable(it) && Rect.intersects(nearby, Rect().also(it::getBoundsInScreen)) }) {
                return null
            }
            snapshot.filter(::isSendButton).singleOrNull() ?: return null
        }

        val buttonId = button.viewIdResourceName?.takeIf { it.startsWith("${target.packageName}:id/") }
        val canLearn = cachedButton == null && editorKey != null && buttonId != null
        val before = if (canLearn) matchingMessages(tree, draft) else 0
        if (!button.refresh() || !isSendButton(button) || !draftStillPresent()) return null
        val clicked = clickVerifiedSendButton(button)
        val delivered = when {
            !clicked && isConversationEditor(target, field) ->
                SendResult(SendState.REQUESTED, "Send button reported a rejected click")
            !clicked -> SendResult(if (draftStillPresent()) SendState.FAILED else SendState.UNVERIFIED,
                "Send button rejected the click")
            cachedButton != null -> SendResult(SendState.REQUESTED, "Previously learned Send button invoked")
            else -> SendResult(SendState.REQUESTED, "Discovered Send button invoked")
        }
        if (clicked && canLearn) {
            repeat(5) {
                delay(90)
                if (!matches(target)) return delivered
                val current = refreshedEditor()?.takeIf { sameField(field, it) && editorText(it).isBlank() }
                if (current != null && root()?.let { matchingMessages(it, draft) > before } == true) {
                    learnedSend.edit().putString(editorKey, buttonId).apply()
                    return SendResult(SendState.VERIFIED, "Message verified and Send button remembered")
                }
            }
        }
        // The app may dispatch the click asynchronously. Do not send a second action.
        return delivered
    }

    private fun clickVerifiedSendButton(button: AccessibilityNodeInfo): Boolean = button.performAction(AccessibilityNodeInfo.ACTION_CLICK)

    private fun matchingMessages(tree: AccessibilityNodeInfo, draft: String): Int {
        val text = draft.trim()
        return nodes(tree).count { node ->
            node.isVisibleToUser && !node.isEditable && (
                node.text?.toString()?.trim() == text ||
                    node.contentDescription?.toString()?.trim() == text
                )
        }
    }

    private fun composerSendButton(field: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        if (pkg == TEAMS && field.viewIdResourceName != "$TEAMS:id/message_area_edit_text") return null
        val nearby = Rect().also(field::getBoundsInScreen)
        if (nearby.isEmpty) return null
        val padding = (96 * service.resources.displayMetrics.density).toInt()
        nearby.inset(-padding, -padding)
        val tree = root() ?: return null
        if ((pkg == CHATGPT || pkg == GOOGLE_MESSAGES) && Build.VERSION.SDK_INT >= 33) {
            // The draft may be fresh while the separately rendered Send button is still cached.
            service.clearCachedSubtree(tree)
            if (!tree.refresh()) return null
        }
        val group = if (pkg == CHATGPT || pkg == GOOGLE_MESSAGES) {
            generateSequence(field.parent) { it.parent }.take(12).takeWhile { node ->
                val bounds = Rect().also(node::getBoundsInScreen)
                node.windowId == field.windowId && !bounds.isEmpty && bounds.height() <= nearby.height()
            }.lastOrNull()
        } else null
        fun candidates(start: AccessibilityNodeInfo) = nodes(start).filter { node ->
            if (node == field || node.packageName?.toString() != pkg || node.windowId != field.windowId ||
                !node.isEnabled
            ) return@filter false
            val isSend = when (pkg) {
                TEAMS -> node.viewIdResourceName == "$TEAMS:id/message_area_send_btn"
                GOOGLE_MESSAGES -> isGoogleMessagesSendLabel(node.contentDescription) ||
                    isGoogleMessagesSendLabel(node.text)
                else -> {
                    val label = node.contentDescription?.toString()?.trim()?.lowercase()
                    val text = node.text?.toString()?.trim()?.lowercase()
                    val id = node.viewIdResourceName.orEmpty().substringAfterLast('/')
                    label in SEND_LABELS || text in SEND_LABELS || id in SEND_IDS
                }
            }
            isSend && Rect.intersects(nearby, Rect().also(node::getBoundsInScreen))
        }.mapNotNull { label ->
            generateSequence(label) { it.parent }.take(6).firstOrNull { it.isClickable }?.takeIf {
                val bounds = Rect().also(it::getBoundsInScreen)
                it.windowId == field.windowId && it != field && !it.isEditable &&
                    bounds.contains(Rect().also(label::getBoundsInScreen)) &&
                    bounds.width() <= padding && bounds.height() <= padding
            }
        }.distinct().take(2).toList()
        val scoped = group?.let(::candidates).orEmpty()
        return scoped.ifEmpty { candidates(tree) }.singleOrNull()
    }

    suspend fun pasteImage(target: Destination?, clip: ClipData, observe: (String, String?) -> Unit): Boolean =
        requestImagePaste(target, clip, observe) in listOf(ImagePaste.REQUESTED, ImagePaste.UNCERTAIN)

    suspend fun requestImagePaste(
        target: Destination?, clip: ClipData, observe: (String, String?) -> Unit,
    ): ImagePaste = withKeyboardPreserved { allowFocus ->
        fun unavailable(reason: String, result: ImagePaste = ImagePaste.UNAVAILABLE): ImagePaste {
            observe("Image insertion unavailable", reason)
            return result
        }
        if (target == null || !matches(target)) return unavailable("Original app or window is unavailable")
        if (passwordFocused()) return unavailable("Password field focused")
        val original = awaitInsertionEditor(target, observe)
            ?: return unavailable("No eligible editor in the original window", ImagePaste.NO_EDITOR)
        val chatGpt = target.packageName == CHATGPT
        if (allowFocus && !original.isFocused && original.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) delay(110)

        // Focus and clipboard changes can rebuild a Compose editor and its Paste action.
        // Keep all waits before the clipboard write to minimize the chance of pasting a different clip.
        for (attempt in 0..4) {
            if (!matches(target) || passwordFocused()) return unavailable("Destination changed or password field focused")
            val last = attempt == 4
            val field = refreshedEditor()
            if (field != null && !sameField(original, field)) return unavailable("The editor changed")
            if (field == null) {
                if (!chatGpt || last) return unavailable("Editor unavailable", ImagePaste.NO_EDITOR)
                delay(80)
                continue
            }
            if (field.isFocused) ModsKeyboard.offerImage(target.packageName, clip)?.let { result ->
                observe("Image paste requested", "Direct keyboard attachment, unverified")
                return@withKeyboardPreserved result
            }
            val ime = if (Build.VERSION.SDK_INT >= 33 && field.isFocused) service.inputMethod else null
            val info = if (Build.VERSION.SDK_INT >= 33) ime?.currentInputEditorInfo else null
            val connection = if (Build.VERSION.SDK_INT >= 33 && info?.packageName == target.packageName)
                ime?.currentInputConnection else null
            val route = imageRoute(chatGpt, field.isFocused, connection != null,
                info?.contentMimeTypes.orEmpty().any(clip.description::hasMimeType),
                field.actionList.any { it.id == AccessibilityNodeInfo.ACTION_PASTE }, last)
            if (route == ImageRoute.WAIT) {
                delay(80)
                continue
            }
            if (!matches(target) || passwordFocused()) return unavailable("Destination changed or password field focused")
            clipboard.setPrimaryClip(clip)
            if (Build.VERSION.SDK_INT >= 33 && route == ImageRoute.KEYBOARD && connection != null) {
                try {
                    connection.performContextMenuAction(android.R.id.paste)
                } catch (_: RuntimeException) {
                    return unavailable("Keyboard paste unconfirmed", ImagePaste.UNCERTAIN)
                }
                observe("Image paste requested", "Input connection paste, attachment unverified")
                return@withKeyboardPreserved ImagePaste.REQUESTED
            }
            if (!field.refresh() || !editable(field) || !matches(target) || passwordFocused() ||
                !field.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                return unavailable("Image copied but editor did not accept paste", ImagePaste.COPIED)
            }
            observe("Image paste requested", "Accessibility paste, attachment unverified")
            return@withKeyboardPreserved ImagePaste.REQUESTED
        }
        unavailable("Editor unavailable", ImagePaste.NO_EDITOR)
    }

    fun copy(text: String) {
        if (service.screenAllowed()) clipboard.setPrimaryClip(ClipData.newPlainText("Dictation", text))
    }

    companion object {
        private const val CHATGPT = "com.openai.chatgpt"
        private const val TEAMS = "com.microsoft.teams"
        private val SEND_LABELS = setOf("send", "send message", "send prompt")
        private val SEND_IDS = setOf("send_button", "sendMessageButton", "send_message_button", "send")

        private fun editorText(field: AccessibilityNodeInfo) =
            if (field.isShowingHintText) "" else field.text?.toString().orEmpty()

        private fun isAllSelected(field: AccessibilityNodeInfo, length: Int): Boolean {
            val start = field.textSelectionStart
            val end = field.textSelectionEnd
            return minOf(start, end) == 0 && maxOf(start, end) == length
        }

        private fun setSelection(field: AccessibilityNodeInfo, start: Int, end: Int) =
            field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end)
            })

        fun nodes(root: AccessibilityNodeInfo, limit: Int = 350): Sequence<AccessibilityNodeInfo> = sequence {
            val queue = ArrayDeque(listOf(root))
            var remaining = limit
            while (queue.isNotEmpty() && remaining-- > 0) {
                val node = queue.removeFirst()
                if (!node.isVisibleToUser) continue
                yield(node)
                for (index in 0 until node.childCount) node.getChild(index)?.let(queue::addLast)
            }
        }
    }
}
