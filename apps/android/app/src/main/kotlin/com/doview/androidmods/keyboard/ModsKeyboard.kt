package com.doview.androidmods.keyboard

import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.res.Configuration
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.inputmethodservice.InputMethodService
import android.os.SystemClock
import android.view.*
import android.view.inputmethod.*
import android.widget.*
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.mods
import com.doview.androidmods.platform.ImagePaste
import com.doview.androidmods.platform.ModsAccessibilityService
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.filterNotNull
import kotlin.math.abs
import kotlin.math.roundToInt

/** Android owns the connection. Never hold an editor, selection or draft across callbacks. */
class ModsKeyboard : InputMethodService() {
    private val imagePreferences by lazy { ImagePreferences(this) }
    private var panel: LinearLayout? = null
    private var layout = KeyboardLayout(0, 0)
    private var layer = Layer.LETTERS
    private var shifted = false
    private var locked = false
    private var shiftAt = 0L
    private var settingsJob: Job? = null
    private var settings = ModsConfig()
    private var repeatJob: Job? = null
    private val letters = mutableListOf<Pair<TextView, String>>()
    private var shiftKey: TextView? = null
    private val dark get() = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private fun dp(px: Int) = (px * resources.displayMetrics.density).roundToInt()
    private val compact get() = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE

    override fun onEvaluateFullscreenMode() = false

    override fun onCreateInputView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(3), dp(3), dp(3), dp(5))
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = (view.rootWindowInsets ?: insets).getInsets(WindowInsets.Type.navigationBars())
                view.setPadding(dp(3) + bars.left, dp(3), dp(3) + bars.right, dp(5) + bars.bottom)
                insets
            }
            post { requestApplyInsets() }
        }
        panel = this
    }

    override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        active = this
        layout = KeyboardLayout(info.inputType, info.imeOptions)
        layer = layout.initial
        shifted = false
        locked = false
        shiftAt = 0
        settings = mods.config.value ?: ModsConfig(keyboardTools = false)
        render()
        settingsJob?.cancel()
        settingsJob = CoroutineScope(Dispatchers.Main.immediate).launch {
            mods.config.filterNotNull().collect {
                if (settings != it) { settings = it; render() }
            }
        }
    }

    private fun stopInput() {
        if (active === this) active = null
        settingsJob?.cancel()
        repeatJob?.cancel()
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        stopInput()
        super.onFinishInputView(finishingInput)
    }

    override fun onFinishInput() {
        stopInput()
        super.onFinishInput()
    }

    override fun onDestroy() {
        stopInput()
        super.onDestroy()
    }

    private fun canUseTools() = !layout.sensitive && mods.config.value?.keyboardTools == true &&
        !getSystemService(KeyguardManager::class.java).isKeyguardLocked && mods.profilePrivacy.allowed()

    private fun notifyUser(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    private fun tools(action: String) {
        val pkg = currentInputEditorInfo?.packageName ?: return
        if (!canUseTools()) return notifyUser("Keyboard tools unavailable in this field")
        if (action == "Paste") {
            if (mods.config.value?.clipboardEnabled != true) return notifyUser("Enable Clipboard in Android Mods")
            val clip = runCatching { getSystemService(ClipboardManager::class.java).primaryClip }.getOrNull()
                ?: return notifyUser("Clipboard is empty or unavailable")
            val connection = currentInputConnection ?: return
            val image = offerImage(pkg, clip)
            if (image != null) {
                notifyUser("Check the attachment before sending")
            } else if (clip.itemCount == 1 && clip.getItemAt(0).text != null && clip.getItemAt(0).uri == null) {
                val text = clip.getItemAt(0).text.toString()
                if (!connection.commitText(text, 1)) notifyUser("Check the field before pasting again")
            } else if (!connection.performContextMenuAction(android.R.id.paste)) {
                notifyUser("Use this app’s Paste or Attach button")
            }
        } else if (action == "Dictate") {
            if (!ModsAccessibilityService.launchShortcut()) notifyUser("Enable Dictation and Android Mods accessibility")
        } else if (!ModsAccessibilityService.openKeyboardTools(pkg, action == "Images")) {
            notifyUser("Focus an editor and enable Clipboard and Android Mods accessibility")
        }
    }

    private fun render() {
        val root = panel ?: return
        repeatJob?.cancel()
        root.removeAllViews()
        root.setBackgroundColor(if (dark) 0xff10141a.toInt() else 0xffe7ebf3.toInt())
        letters.clear()
        shiftKey = null
        if (canUseTools()) {
            row(if (compact) 32 else 44) {
                for (name in listOf("Paste", "Clipboard", "Images", "Dictate")) {
                    val button = key(name, accent = name == "Dictate", small = true) { tools(name) }
                    if (name == "Images") button.setOnLongClickListener {
                        val pkg = currentInputEditorInfo?.packageName
                        if (pkg != null && canUseTools()) notifyUser(imagePreferences.toggle(pkg))
                        true
                    }
                }
            }
        }
        if (layer == Layer.PAD) {
            for (digits in listOf("123","456","789")) row { characters(digits) }
            row {
                for (symbol in layout.padSymbols) key(symbol) { type(symbol) }
                key("0") { type("0") }
                deleteKey()
                enterKey()
            }
            row { picker(); key("ABC") { switch(Layer.LETTERS) } }
            return
        }
        if (settings.keyboardNumbers && !compact) row(43) {
            characters(if (layer == Layer.SYMBOLS || layer == Layer.MORE) ".,!?-+@#&%" else "1234567890")
        }
        when (layer) {
            Layer.LETTERS -> {
                row { characters("qwertyuiop") }
                row {
                    spacer()
                    characters("asdfghjkl")
                    spacer()
                }
                row {
                    shiftKey = key("⇧", 1.5f, name = "Shift") {
                        val now = SystemClock.uptimeMillis()
                        locked = !locked && now - shiftAt < 360
                        shifted = locked || !shifted
                        shiftAt = if (locked) 0 else now
                        updateCase()
                    }
                    characters("zxcvbnm")
                    deleteKey()
                }
                refreshCaps()
            }
            Layer.SYMBOLS, Layer.MORE -> {
                val more = layer == Layer.MORE
                row { characters(if (more) "~`|•√π÷×{}" else "1234567890") }
                row { characters(if (more) "£€¥¢^°=[]\\" else "@#\u0024%&-*+()") }
                row {
                    key(if (more) "123" else "=\\<", 1.5f, small = true) { switch(if (more) Layer.SYMBOLS else Layer.MORE) }
                    characters(if (more) "_©®™<>✓" else "!?\"':;/")
                    deleteKey()
                }
            }
            Layer.EMOJI -> {
                for (icons in listOf("😀 😂 😊 😅 🤣 😍 😎 🥳", "👍 🙏 👋 👌 👏 🤔 😭 😉", "❤️ 💙 🔥 🎉 🙌 ✅ 💯 😬")) {
                    row { for (emoji in icons.split(' ')) key(emoji) { type(emoji) } }
                }
            }
            Layer.PAD -> Unit
        }
        row {
            val abc = layer == Layer.LETTERS
            key(if (!abc) "ABC" else if (layout.numeric) "123" else "?123", 1.45f, small = true) {
                switch(if (!abc) Layer.LETTERS else if (layout.numeric) Layer.PAD else Layer.SYMBOLS)
            }
            picker()
            val punctuation = if (layout.email) "@" else if (layout.url) "/" else ","
            key(punctuation) { type(punctuation) }
            if (!layout.sensitive) key(if (layer == Layer.EMOJI) "⌫" else "☺", name = if (layer == Layer.EMOJI) "Delete" else "Emoji") {
                if (layer == Layer.EMOJI) backspace() else switch(Layer.EMOJI)
            }
            val space = key("English", 3.8f, name = "Space", small = true) { type(" ") }
            cursorGesture(space)
            key(".") { type(".") }
            enterKey()
        }
    }

    private fun switch(next: Layer) {
        layer = next
        render()
    }

    private fun row(height: Int = if (compact) 39 else 52, add: LinearLayout.() -> Unit) {
        val row = LinearLayout(this)
        panel?.addView(row, LinearLayout.LayoutParams(-1, dp(height)))
        row.add()
    }

    private fun LinearLayout.spacer() = addView(Space(context), LinearLayout.LayoutParams(0, -1, .5f))

    private fun LinearLayout.key(label: String, weight: Float = 1f, name: String = label, small: Boolean = false,
                                 accent: Boolean = false, action: () -> Unit): TextView {
        val key = TextView(context)
        val fill = if (accent) { if (dark) 0xff9ccaff else 0xff205ca7 }
            else if (dark) { if (weight > 1f) 0xff293546 else 0xff202831 } else 0xffffffff
        val shape = GradientDrawable().apply {
            cornerRadius = dp(if (accent) 22 else 10).toFloat()
            setColor(fill.toInt())
        }
        key.background = RippleDrawable(android.content.res.ColorStateList.valueOf(0x6658a6ff), shape, null)
        key.setTextColor(if (dark xor accent) 0xfff0f4fa.toInt() else 0xff111a26.toInt())
        key.gravity = Gravity.CENTER
        key.isSingleLine = true
        key.textSize = if (small) 14f else 22f
        key.setAutoSizeTextTypeUniformWithConfiguration(9, if (small) 14 else 22, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
        key.text = label
        key.contentDescription = name
        key.isFocusable = true
        key.setOnClickListener {
            if (settings.keyboardHaptics) key.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
            action()
        }
        addView(key, LinearLayout.LayoutParams(0, -1, weight).apply { setMargins(dp(2),dp(3),dp(2),dp(3)) })
        return key
    }

    private fun LinearLayout.characters(text: String) {
        for (ch in text) {
            val label = ch.toString()
            val key = key(label) { type(if (shifted && layer == Layer.LETTERS) label.uppercase() else label) }
            if (ch in 'a'..'z') letters += key to label
        }
    }

    private fun LinearLayout.picker() {
        key("🌐", name = "Switch keyboard") { getSystemService(InputMethodManager::class.java).showInputMethodPicker() }
    }

    private fun LinearLayout.enterKey() {
        key(layout.enter, 1.65f, name = if (layout.enter == "↵") "Enter" else layout.enter,
            small = layout.enter != "↵", accent = true) {
            if (layout.enter == "↵" && layout.type != 0 && !layout.numeric) type("\n")
            else if (layout.enter == "↵") sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
            else currentInputConnection?.performEditorAction(layout.action)
        }
    }

    private fun LinearLayout.deleteKey() {
        val key = key("⌫", 1.5f, name = "Backspace") { backspace() }
        key.setOnLongClickListener {
            repeatJob?.cancel()
            repeatJob = CoroutineScope(Dispatchers.Main.immediate).launch {
                while (isActive && key.isPressed && active === this@ModsKeyboard) {
                    backspace()
                    delay(60)
                }
            }
            true
        }
    }

    @Suppress("ClickableViewAccessibility")
    private fun cursorGesture(key: View) {
        var anchor = 0f
        var moved = false
        key.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> { anchor = event.x; moved = false }
                MotionEvent.ACTION_MOVE -> {
                    val step = dp(14)
                    while (abs(event.x - anchor) >= step) {
                        val right = event.x > anchor
                        sendDownUpKeyEvents(if (right) KeyEvent.KEYCODE_DPAD_RIGHT else KeyEvent.KEYCODE_DPAD_LEFT)
                        anchor += if (right) step else -step
                        moved = true
                    }
                }
                MotionEvent.ACTION_UP -> if (!moved) key.performClick()
            }
            true
        }
    }

    private fun backspace() {
        sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
        if (!locked) refreshCaps()
    }

    private fun type(text: String) {
        shiftAt = 0
        if ((layout.type == 0 || layout.numeric) && text.length == 1 && text[0].isDigit()) sendKeyChar(text[0])
        else currentInputConnection?.commitText(text, 1)
        if (!locked && layer == Layer.LETTERS && shifted) { shifted = false; updateCase() }
        if (!locked && text in listOf(" ", ".", "!", "?")) refreshCaps()
    }

    private fun refreshCaps() {
        if (locked || layer != Layer.LETTERS) return
        shifted = settings.keyboardCapitalization && layout.capMode != 0 &&
            (currentInputConnection?.getCursorCapsMode(layout.capMode) ?: 0) != 0
        updateCase()
    }

    private fun updateCase() {
        shiftKey?.text = if (locked) "⇪" else if (shifted) "⬆" else "⇧"
        for ((key, label) in letters) {
            key.text = if (shifted) label.uppercase() else label
            key.contentDescription = key.text
        }
    }

    companion object {
        private var active: ModsKeyboard? = null

        private fun forEditor(pkg: String) = active?.takeIf {
            it.isInputViewShown && it.currentInputEditorInfo?.packageName == pkg && it.canUseTools()
        }

        internal fun commit(pkg: String, text: String): Boolean {
            val connection = forEditor(pkg)?.currentInputConnection ?: return false
            // A false return is ambiguous once dispatched. Let Composer verify the resulting draft.
            connection.commitText(text, 1)
            return true
        }

        internal fun offerImage(pkg: String, clip: ClipData): ImagePaste? {
            val keyboard = forEditor(pkg) ?: return null
            if (keyboard.imagePreferences.clipboardOnly(pkg)) return null
            val types = keyboard.currentInputEditorInfo?.contentMimeTypes ?: return null
            val connection = keyboard.currentInputConnection ?: return null
            if (clip.itemCount != 1) return null
            val uri = clip.getItemAt(0).uri?.takeIf { it.scheme == "content" } ?: return null
            val mime = (0 until clip.description.mimeTypeCount).map(clip.description::getMimeType)
                .firstOrNull { it.startsWith("image/") && '*' !in it && types.any { t -> ClipDescription.compareMimeTypes(it, t) } }
                ?: return null
            val image = InputContentInfo(uri, ClipDescription("Image", arrayOf(mime)), null)
            return try {
                if (connection.commitContent(image, InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION, null))
                    ImagePaste.REQUESTED else ImagePaste.UNCERTAIN
            } catch (_: RuntimeException) { ImagePaste.UNCERTAIN }
        }
    }
}
