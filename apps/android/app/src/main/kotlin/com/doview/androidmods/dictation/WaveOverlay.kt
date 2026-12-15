package com.doview.androidmods.dictation

import android.accessibilityservice.AccessibilityService
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Build
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.util.Size
import android.view.Gravity
import android.view.MotionEvent
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import com.doview.androidmods.actions.ActionProgress
import com.doview.androidmods.core.PopupStyle
import com.doview.androidmods.history.ActionCitation
import com.doview.androidmods.mods
import com.doview.androidmods.platform.screenAllowed
import com.doview.androidmods.quickactions.QuickPanel
import com.doview.androidmods.ui.OverlayDesign
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.dictate.overlay.OverlayRearCamera
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

internal fun ClipData.isSensitive(): Boolean =
    description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true

internal class WaveOverlay(private val service: AccessibilityService) {
    private val windows = service.getSystemService(WindowManager::class.java)
    private val settings get() = service.mods.settings
    private var overlay: Controls? = null
    private var closing: View? = null
    private var imageMenu: View? = null

    val imageMenuOpen get() = imageMenu != null

    data class Actions(
        val settings: () -> Unit, val stop: () -> Unit, val cancel: () -> Unit,
        val photo: () -> Unit, val preview: () -> Unit, val image: () -> Unit, val imageFrom: (DockImageSource) -> Unit,
        val menuSources: () -> List<DockImageSource>, val onImageMenuOpened: () -> Unit,
        val text: () -> Unit, val selectAll: () -> Unit,
        val send: () -> Unit, val retry: () -> Unit,
    )

    private class Controls(
        val style: PopupStyle,
        val root: FrameLayout,
        val capsule: FrameLayout,
        val layout: WindowManager.LayoutParams,
        val main: LinearLayout,
        val waveform: Wave,
        val progress: ProgressBar,
        val label: TextView,
        val shutter: FrameLayout,
        val camera: ImageView,
        val cameraProgress: ProgressBar,
        val image: FrameLayout,
        val imageProgress: ProgressBar,
        val badge: TextView,
        val pasteText: FrameLayout,
        val textBadge: TextView,
        val selectAll: FrameLayout,
        val selectIcon: ImageView,
        val send: FrameLayout,
        val sendIcon: ImageView,
        val actions: Actions,
        val timeline: OverlayActionTimeline?,
    ) {
        var busyImage: String? = null
        val imageBadges = mutableMapOf<String, Pair<Int, Int?>>()
        var gesture: Drag? = null
        val baseWidth = layout.width
        val baseHeight = layout.height
        var contentHeight = baseHeight
        var hint: TextView? = null
        var panel: View? = null
        var input: EditText? = null
    }

    private class Drag(
        val fingerX: Float, val fingerY: Float, val startX: Int, val startY: Int, val area: Placement,
    ) {
        var moving = false
    }

    private data class Placement(
        val left: Int, val top: Int, val right: Int, val bottom: Int, val visibleBottom: Int,
    )

    fun show(
        style: PopupStyle,
        dockSizePercent: Int,
        showCloseButton: Boolean,
        actions: Actions,
        anchor: Rect?,
        verbose: Boolean = false,
    ): Boolean {
        dismiss()
        val dock = style == PopupStyle.DOCK
        val scale = if (dock) dockSizePercent / 100f else 1f
        fun size(value: Int) = (value * scale).roundToInt()
        val iconSize = size(15)
        val selectSize = size(16)
        val cameraProgressSize = size(13)
        val root = FrameLayout(service).apply {
            clipChildren = false
            // Receive temporary clipboard window focus without highlighting the first button.
            isFocusableInTouchMode = true
            defaultFocusHighlightEnabled = false
            descendantFocusability = FrameLayout.FOCUS_BEFORE_DESCENDANTS
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        val capsule = FrameLayout(service).apply {
            background = surface(CAPSULE, BORDER, radius = if (dock) size(22) else 28)
            elevation = dp(size(5)).toFloat()
            clipToOutline = true
        }
        val gear = control("Dictation settings", actions.settings)
        gear.addView(icon(R.drawable.mods_overlay_settings, iconSize).apply { setColorFilter(MUTED) }, centered(iconSize))

        val cancel = if (showCloseButton) control("Cancel dictation", actions.cancel).apply {
            addView(icon(R.drawable.mods_overlay_close, iconSize).apply { setColorFilter(MUTED) }, centered(iconSize))
        } else null

        val wave = Wave(service, scale)
        val progress = progress(iconSize)
        val label = text().apply {
            textSize = 13f * scale
            maxLines = 2
            includeFontPadding = false
            ellipsize = TextUtils.TruncateAt.END
            visibility = View.GONE
        }
        val waveformWidth = when (style) {
            PopupStyle.CARD -> 96
            PopupStyle.BAR -> 50
            PopupStyle.DOCK -> 56
        }
        val main = LinearLayout(service).apply {
            gravity = Gravity.CENTER
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(size(3)), 0, dp(size(3)), 0)
            contentDescription = "Recording. Stop and transcribe"
            setOnClickListener { actions.stop() }
            addView(wave, LinearLayout.LayoutParams(dp(size(waveformWidth)), dp(size(if (dock) 28 else 34))))
            addView(progress, LinearLayout.LayoutParams(dp(iconSize), dp(iconSize)).apply {
                if (style == PopupStyle.CARD) marginEnd = dp(6)
            })
            addView(label, LinearLayout.LayoutParams(-2, -2))
        }

        val camera = icon(R.drawable.mods_overlay_photo, iconSize)
        val cameraProgress = progress(cameraProgressSize)
        val shutter = control("Take a rear-camera photo", actions.photo).apply {
            tooltipText = null
            setOnLongClickListener { actions.preview(); true }
            addView(camera, centered(iconSize))
            addView(cameraProgress, centered(cameraProgressSize))
        }

        val badge = pasteBadge(scale)
        val image = historyControl("Paste a recent image", actions.image, R.drawable.mods_overlay_image, iconSize, badge, stacked = dock)
        val imageProgress = progress(iconSize)
        image.addView(imageProgress, centered(iconSize))
        val textBadge = pasteBadge(scale)
        val pasteText = historyControl("Paste recent text", actions.text, R.drawable.mods_overlay_text, iconSize, textBadge, stacked = dock)
        val selectIcon = icon(R.drawable.mods_overlay_select_all, selectSize)
        val selectAll = control("Select all draft text", actions.selectAll).apply { addView(selectIcon, centered(selectSize)) }

        val sendIcon = icon(R.drawable.mods_overlay_send, iconSize)
        val send = control("Auto Send off", actions.send).apply { addView(sendIcon, centered(iconSize)) }
        when (style) {
            PopupStyle.CARD -> {
                val headerSideWidth = if (cancel != null) 44 else 0
                val footerGearWidth = if (cancel == null) 36 else 0
                val cardWidth = 206 + footerGearWidth
                root.place(capsule, cardWidth, 94, x = 4, y = 4)
                if (cancel != null) capsule.place(gear, headerSideWidth, 46, x = 0, y = 2)
                capsule.place(main, cardWidth - 2 * headerSideWidth, 48, x = headerSideWidth, y = 0)
                if (cancel != null) capsule.place(cancel, headerSideWidth, 46, x = cardWidth - headerSideWidth, y = 2)
                capsule.place(View(service).apply {
                    setBackgroundColor(DIVIDER)
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }, cardWidth - 48, 1, x = 24, y = 47)
                capsule.place(shutter, 36, 44, x = 3, y = 48)
                capsule.place(image, 46, 44, x = 39, y = 48)
                capsule.place(pasteText, 46, 44, x = 85, y = 48)
                capsule.place(selectAll, 36, 44, x = 131, y = 48)
                if (cancel == null) capsule.place(gear, footerGearWidth, 44, x = 167, y = 48)
                capsule.place(send, 36, 44, x = 167 + footerGearWidth, y = 48)
            }
            PopupStyle.BAR -> {
                val rowStart = if (cancel != null) 28 else 0
                root.place(capsule, 268 + rowStart, 48, x = 4, y = 4)
                if (cancel != null) capsule.place(gear, 28, 48, x = 0, y = 0)
                capsule.place(main, 58, 48, x = rowStart, y = 0)
                capsule.place(shutter, 30, 48, x = rowStart + 58, y = 0)
                capsule.place(image, 46, 48, x = rowStart + 88, y = 0)
                capsule.place(pasteText, 46, 48, x = rowStart + 134, y = 0)
                capsule.place(selectAll, 30, 48, x = rowStart + 180, y = 0)
                if (cancel == null) capsule.place(gear, 28, 48, x = 210, y = 0)
                capsule.place(send, 30, 48, x = 238, y = 0)
                if (cancel != null) capsule.place(cancel, 28, 48, x = 268, y = 0)
            }
            PopupStyle.DOCK -> {
                val density = service.resources.displayMetrics.density
                val labelWidth = ceil(badge.paint.measureText("30/30") / density).toInt()
                val labelHeight = ceil(badge.lineHeight / density).toInt()
                val columnWidth = maxOf(size(40), labelWidth + size(8))
                val dockWidth = columnWidth * 2
                val headerHeight = if (cancel != null) size(38) else 0
                val waveformPadding = size(3)
                val waveformSideInset = size(8)
                val waveformTop = if (cancel != null) headerHeight else waveformSideInset - waveformPadding
                val waveformRowHeight = size(32) + 2 * waveformPadding
                val waveformBottom = waveformTop + waveformRowHeight
                val historyTop = waveformBottom + size(4)
                val historyHeight = maxOf(size(44), labelHeight + size(24))
                val toolsHeight = size(44)
                val toolsTop = historyTop + historyHeight
                val sendTop = toolsTop + toolsHeight
                val sendHeight = size(40)
                val sendLeft = if (cancel == null) columnWidth else 0
                val inset = size(4)
                root.place(capsule, dockWidth, sendTop + sendHeight, x = inset, y = inset)
                if (cancel != null) {
                    capsule.place(gear, columnWidth, headerHeight, x = 0, y = 0)
                    capsule.place(cancel, columnWidth, headerHeight, x = columnWidth, y = 0)
                }
                main.background = InsetDrawable(
                    surface(DOCK_WAVE, radius = size(18)),
                    dp(waveformSideInset), dp(waveformPadding), dp(waveformSideInset), dp(waveformPadding),
                )
                main.setPadding(0, 0, 0, 0)
                capsule.place(main, dockWidth, waveformRowHeight, x = 0, y = waveformTop)
                capsule.place(image, columnWidth, historyHeight, x = 0, y = historyTop)
                capsule.place(pasteText, columnWidth, historyHeight, x = columnWidth, y = historyTop)
                capsule.place(shutter, columnWidth, toolsHeight, x = 0, y = toolsTop)
                capsule.place(selectAll, columnWidth, toolsHeight, x = columnWidth, y = toolsTop)
                if (cancel == null) capsule.place(gear, columnWidth, sendHeight, x = 0, y = sendTop)
                capsule.place(send, dockWidth - sendLeft, sendHeight, x = sendLeft, y = sendTop)
                val dividerInset = size(16)
                capsule.place(View(service).apply {
                    setBackgroundColor(DIVIDER)
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }, dockWidth - 2 * dividerInset, 1, x = dividerInset, y = sendTop)
            }
        }

        val layout = WindowManager.LayoutParams(
            capsule.layoutParams.width + dp(size(4)) * 2, capsule.layoutParams.height + dp(size(4)) * 2,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply {
            title = "Dictation popup"
            gravity = Gravity.TOP or Gravity.LEFT
            if (Build.VERSION.SDK_INT >= 30) {
                fitInsetsTypes = 0
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            }
            val position = position(this, anchor)
            x = position.x
            y = position.y
        }
        val timeline = if (verbose) OverlayActionTimeline(service).also {
            root.addView(it.view, FrameLayout.LayoutParams(-1, 0).apply { leftMargin = dp(3); rightMargin = dp(3) })
        } else null
        val current = Controls(style, root, capsule, layout, main, wave, progress, label, shutter, camera,
            cameraProgress, image, imageProgress, badge, pasteText, textBadge, selectAll, selectIcon, send, sendIcon, actions, timeline)
        image.setOnClickListener { if (imageMenuOpen) dismissImageMenu() else actions.image() }
        image.setOnLongClickListener { toggleImageMenu(current); true }
        bindDrag(current)
        return try {
            root.alpha = 0f
            root.translationY = dp(5).toFloat()
            windows.addView(root, layout)
            overlay = current
            root.animate().alpha(1f).translationY(0f).setDuration(140).start()
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    fun reposition(anchor: Rect?) {
        val current = overlay ?: return
        if (current.gesture != null) return
        val position = position(current.layout, anchor)
        move(current, position.x, position.y)
    }

    private fun placement(layout: WindowManager.LayoutParams): Placement {
        val edge = dp(10)
        if (Build.VERSION.SDK_INT >= 30) {
            val metrics = windows.currentWindowMetrics
            val bars = metrics.windowInsets.getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
            )
            val left = bars.left + edge
            val top = bars.top + edge
            val bottom = (metrics.bounds.height() - bars.bottom - edge - layout.height).coerceAtLeast(top)
            val keyboard = metrics.windowInsets.getInsets(WindowInsets.Type.ime()).bottom
            return Placement(
                left, top,
                (metrics.bounds.width() - bars.right - edge - layout.width).coerceAtLeast(left),
                bottom,
                (metrics.bounds.height() - keyboard - edge - layout.height).coerceIn(top, bottom),
            )
        }
        val display = service.resources.displayMetrics
        val bottom = (display.heightPixels - edge - layout.height).coerceAtLeast(edge)
        return Placement(edge, edge, (display.widthPixels - edge - layout.width).coerceAtLeast(edge), bottom, bottom)
    }

    private fun position(layout: WindowManager.LayoutParams, anchor: Rect?): Point {
        val area = placement(layout)
        val saved = settings.popupPosition()
        val x = saved?.let { area.left + ((area.right - area.left) * it.x).roundToInt() } ?: area.right
        val y = saved?.let { area.top + ((area.bottom - area.top) * it.y).roundToInt() }
            ?: minOf(area.bottom - dp(64), anchor?.let { it.top - layout.height - dp(6) } ?: Int.MAX_VALUE)
        return Point(x, y.coerceIn(area.top, area.visibleBottom))
    }

    private fun move(current: Controls, x: Int, y: Int) {
        val layout = current.layout
        if (layout.x == x && layout.y == y) return
        layout.x = x
        layout.y = y
        runCatching { windows.updateViewLayout(current.root, layout) }
        imageMenu?.let { menu ->
            current.root.post { if (imageMenu === menu) positionImageMenu(current, menu, attach = false) }
        }
    }

    private fun bindDrag(current: Controls) {
        val slop = ViewConfiguration.get(service).scaledTouchSlop
        current.main.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    current.gesture = Drag(event.rawX, event.rawY, current.layout.x, current.layout.y, placement(current.layout))
                    view.isPressed = view.isClickable
                }
                MotionEvent.ACTION_MOVE -> current.gesture?.let { drag ->
                    val dx = event.rawX - drag.fingerX
                    val dy = event.rawY - drag.fingerY
                    if (!drag.moving && (abs(dx) > slop || abs(dy) > slop)) {
                        drag.moving = true
                        view.isPressed = false
                    }
                    if (drag.moving) {
                        val area = drag.area
                        move(current, (drag.startX + dx.roundToInt()).coerceIn(area.left, area.right),
                            (drag.startY + dy.roundToInt()).coerceIn(area.top, area.visibleBottom))
                    }
                }
                MotionEvent.ACTION_UP -> {
                    val drag = current.gesture
                    current.gesture = null
                    view.isPressed = false
                    if (drag?.moving == true) {
                        val layout = current.layout
                        val area = drag.area
                        settings.savePopupPosition(
                            (layout.x - area.left).toFloat() / (area.right - area.left).coerceAtLeast(1),
                            (layout.y - area.top).toFloat() / (area.bottom - area.top).coerceAtLeast(1),
                        )
                    } else if (drag != null && view.isClickable) {
                        view.performClick()
                    }
                }
                MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> {
                    current.gesture?.let { if (it.moving) move(current, it.startX, it.startY) }
                    current.gesture = null
                    view.isPressed = false
                }
            }
            true
        }
    }

    suspend fun primaryImage(): ClipData? = primaryClip()
        ?.takeIf { it.description.hasMimeType("image/*") && it.getItemAt(0).uri != null }

    suspend fun primaryText(): String? = primaryClip()
        ?.takeUnless(ClipData::isSensitive)
        ?.getItemAt(0)?.text?.toString()?.takeIf(String::isNotBlank)

    suspend fun primaryClip(): ClipData? {
        val current = overlay ?: return null
        val view = current.root
        val layout = current.layout
        val flags = layout.flags
        val softInputMode = layout.softInputMode
        val clip = try {
            layout.flags = (flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()) or
                WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
            layout.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_STATE_UNCHANGED
            windows.updateViewLayout(view, layout)
            withTimeoutOrNull(330) {
                while (!view.hasWindowFocus()) delay(16)
                if (service.screenAllowed()) service.getSystemService(ClipboardManager::class.java).primaryClip else null
            }
        } catch (_: RuntimeException) {
            null
        } finally {
            layout.flags = flags
            layout.softInputMode = softInputMode
            if (overlay === current && view.isAttachedToWindow) runCatching { windows.updateViewLayout(view, layout) }
        }
        withTimeoutOrNull(150) {
            while (overlay === current && view.hasWindowFocus()) delay(16)
        }
        return clip
    }

    fun processing() = phase("Transcribing", retry = false)

    fun actionProgress(value: String) {
        val current = overlay ?: return
        current.main.contentDescription = value
        if (current.style == PopupStyle.CARD) {
            current.label.text = value
        } else actionHint(value)
    }

    fun progressStep(event: ActionProgress) {
        val current = overlay ?: return
        val timeline = current.timeline ?: return
        val before = timeline.height
        timeline.update(event)
        if (timeline.height != before) resize(current, current.layout.width, current.contentHeight)
    }

    fun failed() = phase("Retry transcription", retry = true)

    private fun phase(value: String, retry: Boolean) {
        val current = overlay ?: return
        dismissImageMenu()
        clearActionPanel(current)
        current.waveform.visibility = View.GONE
        current.progress.visibility = if (retry) View.GONE else View.VISIBLE
        current.label.text = if (retry && current.style != PopupStyle.CARD) "Retry" else value
        current.label.visibility = if (retry || current.style == PopupStyle.CARD) View.VISIBLE else View.GONE
        current.main.contentDescription = if (retry) "Transcription failed. Retry transcription" else value
        current.main.setOnClickListener(if (retry) View.OnClickListener { current.actions.retry() } else null)
        current.main.isClickable = retry
        for (button in listOf(current.shutter, current.image, current.pasteText, current.selectAll)) {
            button.isEnabled = false
            button.alpha = .45f
        }
    }

    fun update(level: Float) { overlay?.waveform?.add(level) }

    fun rdpDestination(label: String, detail: String, switch: (() -> Unit)?) {
        val current = overlay ?: return
        if (current.panel != null) return
        current.hint?.let(current.root::removeView)
        val badge = text().apply {
            text = label + (if (switch == null) "" else " ⇄") + "\n" + detail
            textSize = 11f
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
            setTextColor(ACCENT)
            setPadding(dp(4), 0, dp(4), 0)
            background = RippleDrawable(ColorStateList.valueOf(RIPPLE), surface(CAPSULE, BORDER, radius = 14), null)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            contentDescription = "$label, $detail" + if (switch != null) ". Tap to switch destination for this dictation" else ""
            tooltipText = contentDescription
            if (switch != null) setOnClickListener { switch() }
        }
        current.hint = badge
        val height = maxOf(dp(48), badge.lineHeight * 2 + dp(8))
        current.root.addView(badge, FrameLayout.LayoutParams(
            minOf(current.baseWidth - dp(8), dp(150)), height, Gravity.TOP or Gravity.CENTER_HORIZONTAL,
        ).apply { topMargin = current.baseHeight })
        resize(current, current.baseWidth, current.baseHeight + height + dp(4))
    }

    fun actionHint(value: String?) {
        val current = overlay ?: return
        if ((value != null && current.timeline != null) || current.panel != null || current.hint?.text?.toString() == value) return
        current.hint?.let(current.root::removeView)
        current.hint = value?.let {
            text().apply {
                text = it
                setTextColor(ACCENT)
                textSize = 11f
                maxLines = 1
                background = surface(CAPSULE, BORDER, radius = 12)
            }.also { badge ->
                current.root.addView(badge, FrameLayout.LayoutParams(
                    minOf(current.baseWidth - dp(8), dp(125)), dp(22), Gravity.TOP or Gravity.CENTER_HORIZONTAL,
                ).apply { topMargin = current.baseHeight })
            }
        }
        resize(current, current.baseWidth, current.baseHeight + if (value == null) 0 else dp(26))
    }

    fun recordReply() {
        val current = overlay ?: return
        clearActionPanel(current)
        current.waveform.visibility = View.VISIBLE
        current.progress.visibility = View.GONE
        current.label.visibility = View.GONE
        current.main.contentDescription = "Recording a reply. Tap to finish"
        current.main.setOnClickListener { current.actions.stop() }
        actionHint("Reply")
    }

    fun showActionPanel(
        title: String,
        message: String,
        buttons: List<Pair<String, () -> Unit>>,
        longMessage: Boolean = false,
        typedReply: ((String) -> Unit)? = null,
        typing: Boolean = false,
        citations: List<ActionCitation> = emptyList(),
        onDictate: (() -> Unit)? = null,
    ) {
        val current = overlay ?: return
        dismissImageMenu()
        clearActionPanel(current)
        actionHint(null)
        current.capsule.visibility = View.GONE
        val panel = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(6))
            background = surface(CAPSULE, BORDER, radius = 20)
        }
        fun line(value: String, emphasis: Boolean) = text().apply {
            text = value
            gravity = Gravity.START
            textSize = if (emphasis) 15f else 14f
            setTextColor(if (emphasis) ACCENT else INK)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        panel.addView(line(title, true))
        val body = line(message, false)
        if (citations.isNotEmpty()) {
            body.setLinkTextColor(ACCENT)
            body.movementMethod = LinkMovementMethod.getInstance()
            body.text = SpannableStringBuilder(message).apply {
                for ((index, citation) in citations.withIndex().sortedByDescending { it.value.offset }) {
                    val offset = citation.offset.coerceIn(0, message.length)
                    val label = " [${index + 1}]"
                    insert(offset, label)
                    setSpan(object : ClickableSpan() {
                        override fun onClick(widget: View) {
                            runCatching {
                                service.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(citation.url))
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                            }
                        }
                    }, offset + 1, offset + label.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
        }
        if (longMessage) {
            val scroller = ScrollView(service).apply { addView(body) }
            panel.addView(scroller, LinearLayout.LayoutParams(-1, dp(170)).apply { topMargin = dp(6) })
        } else {
            body.maxLines = 6
            body.ellipsize = TextUtils.TruncateAt.END
            panel.addView(body, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
        }
        val row = LinearLayout(service).apply { gravity = Gravity.END or Gravity.CENTER_VERTICAL }
        if (typing && typedReply != null) {
            val field = EditText(service).apply {
                hint = "Your reply"
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                maxLines = 2
                setTextColor(INK)
                setHintTextColor(MUTED)
                backgroundTintList = ColorStateList.valueOf(ACCENT)
            }
            current.input = field
            panel.addView(field, LinearLayout.LayoutParams(-1, -2))
            row.addView(panelButton("Submit") {
                val reply = field.text.toString().trim().take(2400)
                if (reply.isNotBlank()) {
                    clearActionPanel(current)
                    typedReply(reply)
                }
            })
            row.addView(panelButton("Back") {
                showActionPanel(title, message, buttons, longMessage, typedReply, citations = citations, onDictate = onDictate)
            })
        } else {
            for ((name, callback) in buttons) row.addView(panelButton(name, callback))
            if (typedReply != null) row.addView(panelButton("Type") {
                showActionPanel(title, message, buttons, longMessage, typedReply, typing = true, citations = citations,
                    onDictate = onDictate)
            })
        }
        if (onDictate != null) {
            val dictate = panelButton("Just dictate", onDictate).apply {
                background = RippleDrawable(ColorStateList.valueOf(RIPPLE), surface(DOCK_WAVE, radius = 12), null)
                typeface = Typeface.DEFAULT_BOLD
            }
            panel.addView(dictate, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        }
        panel.addView(row)
        current.root.addView(panel, FrameLayout.LayoutParams(-1, -2).apply {
            leftMargin = dp(4)
            rightMargin = dp(4)
            topMargin = dp(4)
        })
        current.panel = panel
        val width = minOf(dp(336), service.resources.displayMetrics.widthPixels - dp(22)).coerceAtLeast(dp(160))
        panel.measure(View.MeasureSpec.makeMeasureSpec(width - dp(8), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        if (typing) {
            current.layout.flags = current.layout.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
            current.layout.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            current.layout.y = minOf(current.layout.y, service.resources.displayMetrics.heightPixels / 3)
        }
        resize(current, width, panel.measuredHeight + dp(8))
        current.input?.let { field ->
            field.requestFocus()
            field.post {
                if (overlay === current && current.input === field) {
                    service.getSystemService(InputMethodManager::class.java).showSoftInput(field, InputMethodManager.SHOW_IMPLICIT)
                }
            }
        }
    }

    private fun panelButton(label: String, click: () -> Unit) = text().apply {
        text = label
        setTextColor(ACCENT)
        minHeight = dp(44)
        setPadding(dp(8), 0, dp(8), 0)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        background = RippleDrawable(ColorStateList.valueOf(RIPPLE), null, surface(Color.WHITE))
        setOnClickListener { click() }
    }

    private fun clearActionPanel(current: Controls) {
        val panel = current.panel ?: return
        current.input?.let {
            service.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(it.windowToken, 0)
            it.clearFocus()
        }
        current.input = null
        current.layout.flags = current.layout.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        current.layout.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_UNSPECIFIED
        current.root.removeView(panel)
        current.panel = null
        current.capsule.visibility = View.VISIBLE
        resize(current, current.baseWidth, current.baseHeight)
    }

    private fun resize(current: Controls, width: Int, height: Int) {
        val layout = current.layout
        current.contentHeight = height
        val timelineHeight = current.timeline?.height ?: 0
        val timelineGap = if (timelineHeight > 0) dp(4) else 0
        current.timeline?.view?.let { view ->
            view.layoutParams = (view.layoutParams as FrameLayout.LayoutParams).apply {
                topMargin = height + timelineGap
                this.height = timelineHeight
            }
        }
        layout.width = width
        layout.height = height + timelineGap + timelineHeight
        val area = placement(layout)
        layout.x = layout.x.coerceIn(area.left, area.right)
        layout.y = layout.y.coerceIn(area.top, area.visibleBottom)
        runCatching { windows.updateViewLayout(current.root, layout) }
    }

    fun autoSend(enabled: Boolean) {
        val current = overlay ?: return
        current.sendIcon.setColorFilter(if (enabled) ACCENT else MUTED)
        val description = if (enabled) "Auto Send on" else "Auto Send off"
        current.send.contentDescription = description
        current.send.tooltipText = description
    }

    @androidx.annotation.RequiresApi(28)
    inner class CameraPanel(private val cancel: () -> Unit) : OverlayRearCamera.Preview {
        private val ready = CompletableDeferred<SurfaceTexture>()
        private val frame = CompletableDeferred<Unit>()
        private val shot = PreviewShutter()
        private var output: Surface? = null
        private val panel = QuickPanel(service).column().apply {
            background = surface(CAPSULE, BORDER, radius = 18)
            clipToOutline = true
        }
        private val spinner = progress(28).apply { visibility = View.VISIBLE }
        private val flashIcon = icon(R.drawable.mods_overlay_flash_off, 24)
        private val toggle = control("Flash off") {
            shot.toggleFlash()
            renderFlash()
        }.apply { addView(flashIcon, centered(38)) }
        private val capture = control("Take photo") {
            captureStarted()
            shot.press()
        }.apply {
            background = surface(ACCENT)
            addView(icon(R.drawable.mods_overlay_photo, 26).apply { setColorFilter(CAPSULE) }, centered(26))
            isEnabled = false
            alpha = .45f
        }
        private val screen = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = cancel()
        }
        private var registered = false
        private var closed = false

        private fun renderFlash() {
            val on = shot.flash
            val label = when {
                !toggle.isEnabled -> "Flash unavailable"
                on -> "Flash on"
                else -> "Flash off"
            }
            toggle.contentDescription = label
            toggle.tooltipText = label
            toggle.isSelected = on
            toggle.alpha = if (toggle.isEnabled) 1f else .4f
            flashIcon.setImageResource(if (on) R.drawable.mods_overlay_flash else R.drawable.mods_overlay_flash_off)
            flashIcon.setColorFilter(if (on) CAPSULE else INK)
            flashIcon.background = if (on) surface(ACCENT) else null
            val inset = dp(7)
            flashIcon.setPadding(inset, inset, inset, inset)
        }

        private fun captureStarted() {
            capture.isEnabled = false
            toggle.isEnabled = false
            spinner.visibility = View.VISIBLE
            spinner.contentDescription = "Taking photo"
        }

        override suspend fun attach(size: Size, orientation: Int, rotation: Int, flashAvailable: Boolean): Surface {
            val current = checkNotNull(overlay)
            dismissImageMenu()
            val params = WindowManager.LayoutParams().apply {
                copyFrom(current.layout)
                title = "Dictation camera preview"
                width = 0
                height = 0
                flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
            }
            val bounds = placement(params)
            val ratio = if (orientation % 180 == 0) size.width.toFloat() / size.height else size.height.toFloat() / size.width
            val width = minOf(dp(252), bounds.right - bounds.left)
            val height = minOf((width / ratio).roundToInt(), bounds.bottom - bounds.top - dp(64), dp(324))
            val viewWidth = (height * ratio).roundToInt().coerceAtMost(width)
            val texture = TextureView(service).apply {
                this.rotation = -rotation.toFloat()
                surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                    override fun onSurfaceTextureAvailable(buffer: SurfaceTexture, w: Int, h: Int) {
                        buffer.setDefaultBufferSize(size.width, size.height)
                        ready.complete(buffer)
                    }
                    override fun onSurfaceTextureUpdated(buffer: SurfaceTexture) { frame.complete(Unit) }
                    override fun onSurfaceTextureSizeChanged(buffer: SurfaceTexture, w: Int, h: Int) = Unit
                    override fun onSurfaceTextureDestroyed(buffer: SurfaceTexture): Boolean {
                        if (!closed) cancel()
                        return true
                    }
                }
            }
            val viewport = FrameLayout(service).apply {
                setBackgroundColor(Color.BLACK)
                val sideways = rotation % 180 != 0
                addView(texture, FrameLayout.LayoutParams(
                    if (sideways) height else viewWidth, if (sideways) viewWidth else height, Gravity.CENTER,
                ))
                addView(spinner, centered(28))
            }
            panel.addView(viewport, LinearLayout.LayoutParams(width, height))
            val controls = FrameLayout(service).apply {
                toggle.isEnabled = flashAvailable
                renderFlash()
                addView(toggle, FrameLayout.LayoutParams(dp(52), dp(52), Gravity.START or Gravity.CENTER_VERTICAL))
                addView(capture, centered(52))
                val close = control("Close preview", cancel).apply {
                    addView(icon(R.drawable.mods_overlay_close, 22), centered(22))
                }
                addView(close, FrameLayout.LayoutParams(dp(52), dp(52), Gravity.END or Gravity.CENTER_VERTICAL))
            }
            panel.addView(controls, LinearLayout.LayoutParams(width, dp(64)))
            params.width = width
            params.height = height + dp(64)
            val area = placement(params)
            val anchor = IntArray(2).also(current.shutter::getLocationOnScreen)
            val gap = dp(OverlayDesign.ActionGap)
            val above = current.layout.y - gap - params.height
            val below = current.layout.y + current.layout.height + gap
            val left = current.layout.x - gap - params.width
            val right = current.layout.x + current.layout.width + gap
            params.x = when {
                left >= area.left -> left
                right <= area.right -> right
                else -> (anchor[0] + (current.shutter.width - width) / 2).coerceIn(area.left, area.right)
            }
            params.y = when {
                left >= area.left || right <= area.right ->
                    (anchor[1] + (current.shutter.height - params.height) / 2).coerceIn(area.top, area.visibleBottom)
                above >= area.top -> above.coerceAtMost(area.visibleBottom)
                else -> below.coerceIn(area.top, area.bottom)
            }
            val filter = IntentFilter(Intent.ACTION_SCREEN_OFF).apply { addAction(Intent.ACTION_CONFIGURATION_CHANGED) }
            ContextCompat.registerReceiver(service, screen, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
            registered = true
            windows.addView(panel, params)
            return Surface(ready.await()).also { output = it }
        }

        override suspend fun awaitFrame() = frame.await()

        override suspend fun awaitShutter(flashAvailable: Boolean): Boolean {
            spinner.visibility = View.GONE
            capture.alpha = 1f
            capture.isEnabled = true
            return shot.awaitFlash(flashAvailable)
        }

        override fun close() {
            closed = true
            if (registered) service.unregisterReceiver(screen)
            output?.release()
            if (panel.isAttachedToWindow || panel.parent != null) remove(panel)
        }
    }

    fun takingPhoto(busy: Boolean) {
        val current = overlay ?: return
        current.camera.visibility = if (busy) View.GONE else View.VISIBLE
        current.cameraProgress.visibility = if (busy) View.VISIBLE else View.GONE
        current.shutter.contentDescription = if (busy) "Taking photo" else "Take a rear-camera photo"
    }

    private fun dismissImageMenu() {
        imageMenu?.let(::remove)
        imageMenu = null
    }

    private fun toggleImageMenu(current: Controls) {
        if (imageMenu != null) {
            dismissImageMenu()
            return
        }
        if (overlay !== current || !current.image.isEnabled) return
        val sources = current.actions.menuSources()
        if (sources.isEmpty()) {
            android.widget.Toast.makeText(service, "Choose expanded sources in Image button settings", android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val rows = LinearLayout(service).apply { orientation = LinearLayout.VERTICAL }
        for (source in sources) {
            val row = panelButton(source.label) {
                if (overlay === current && current.image.isEnabled) current.actions.imageFrom(source)
            }
            row.tag = source.id
            row.maxLines = 2
            row.ellipsize = TextUtils.TruncateAt.END
            rows.addView(row, LinearLayout.LayoutParams(-1, dp(48)))
            renderSourceButton(row, source, current.imageBadges[source.id])
        }
        val menu = ScrollView(service).apply {
            background = surface(CAPSULE, BORDER, radius = 16)
            clipToOutline = true
            addView(rows)
            layoutParams = WindowManager.LayoutParams().apply {
                copyFrom(current.layout)
                title = "Dictation image sources"
                width = dp(204).coerceAtMost(service.resources.displayMetrics.widthPixels)
                height = minOf(dp(48 * sources.size.coerceAtMost(6)), service.resources.displayMetrics.heightPixels / 2)
                flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            }
        }
        try {
            positionImageMenu(current, menu, attach = true)
            imageMenu = menu
            current.actions.onImageMenuOpened()
        } catch (_: WindowManager.BadTokenException) {
            // The dictation window closed during the long press.
        }
    }

    private fun positionImageMenu(current: Controls, menu: View, attach: Boolean) {
        val params = menu.layoutParams as WindowManager.LayoutParams
        val area = placement(params)
        val left = current.layout.x - params.width
        params.x = (if (left >= area.left) left else current.layout.x + current.baseWidth).coerceIn(area.left, area.right)
        val anchor = IntArray(2).also(current.image::getLocationOnScreen)
        params.y = (anchor[1] + (current.image.height - params.height) / 2).coerceIn(area.top, area.visibleBottom)
        if (attach) windows.addView(menu, params) else if (menu.isAttachedToWindow) windows.updateViewLayout(menu, params)
    }

    fun imageBusy(source: DockImageSource?) {
        val current = overlay ?: return
        current.busyImage = source?.id
        current.image.getChildAt(0).visibility = if (source == null) View.VISIBLE else View.INVISIBLE
        current.imageProgress.visibility = if (source == null) View.GONE else View.VISIBLE
        if (source != null) {
            current.image.contentDescription = "Pasting from ${source.label}"
        } else {
            current.image.contentDescription = current.image.tooltipText ?: "Paste a recent image"
        }
        for (item in current.actions.menuSources()) {
            imageMenu?.findViewWithTag<TextView>(item.id)?.let { renderSourceButton(it, item, current.imageBadges[item.id]) }
        }
    }

    private fun renderSourceButton(row: TextView, source: DockImageSource, badge: Pair<Int, Int?>?) {
        if (overlay?.busyImage == source.id) {
            row.text = "Pasting · ${source.label}"
            row.contentDescription = row.text
            row.setTextColor(AMBER)
            return
        }
        val count = badge?.first
        val position = badge?.second
        val value = when {
            count == null && source == DockImageSource.CLIPBOARD_ONLY -> ""
            count == null -> "…"
            position == null -> count.toString()
            else -> "$position/$count"
        }
        row.text = "${source.label}  $value"
        row.contentDescription = if (position != null) "${source.label}, next image $position of $count" else row.text
        row.setTextColor(if (position != null) AMBER else ACCENT)
    }

    fun imageStatus(count: Int, position: Int?, source: DockImageSource, main: Boolean) {
        val current = overlay ?: return
        val badge = count to position
        current.imageBadges[source.id] = badge
        imageMenu?.findViewWithTag<TextView>(source.id)?.let { renderSourceButton(it, source, badge) }
        if (!main) return
        current.badge.text = if (position == null) count.toString() else "$position/$count"
        current.badge.setTextColor(if (position == null) MUTED else AMBER)
        val status = if (position == null) "$count available" else "Next image $position of $count"
        val description = "${source.label}. $status. Hold to choose image source."
        if (current.busyImage == null) current.image.contentDescription = description
        current.image.tooltipText = description
    }

    fun selectionActive(active: Boolean) {
        val current = overlay ?: return
        current.selectIcon.setColorFilter(if (active) ACCENT else INK)
        current.selectAll.isSelected = active
        val description = if (active) "Replace selected draft. Tap to deselect" else "Select all draft text"
        current.selectAll.contentDescription = description
        current.selectAll.tooltipText = description
    }

    fun textStatus(count: Int, position: Int?) {
        val current = overlay ?: return
        current.textBadge.text = if (position == null) count.toString() else "$position/$count"
        current.textBadge.setTextColor(if (position == null) MUTED else AMBER)
        val description = if (position == null) "Paste recent text. $count saved"
            else "Paste text $position of $count"
        current.pasteText.contentDescription = description
        current.pasteText.tooltipText = description
    }

    fun dismiss(animated: Boolean = false) {
        dismissImageMenu()
        removeClosing()
        val current = overlay ?: return
        current.input?.let { service.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(it.windowToken, 0) }
        val old = current.root
        overlay = null
        old.animate().cancel()
        if (!animated) {
            remove(old)
            return
        }
        closing = old
        val params = old.layoutParams as? WindowManager.LayoutParams
        if (params != null) {
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            runCatching { windows.updateViewLayout(old, params) }
        }
        old.animate().alpha(0f).translationY(dp(4).toFloat()).setDuration(105).withEndAction {
            if (closing === old) {
                closing = null
                remove(old)
            }
        }.start()
    }

    private fun removeClosing() {
        val view = closing ?: return
        closing = null
        view.animate().cancel()
        remove(view)
    }

    private fun remove(view: View) {
        runCatching { windows.removeViewImmediate(view) }
    }

    private fun FrameLayout.place(view: View, width: Int, height: Int, x: Int, y: Int) {
        addView(view, FrameLayout.LayoutParams(dp(width), dp(height), Gravity.TOP or Gravity.LEFT).apply {
            leftMargin = dp(x)
            topMargin = dp(y)
        })
    }

    private fun centered(size: Int) = FrameLayout.LayoutParams(dp(size), dp(size), Gravity.CENTER)

    private fun control(description: String, click: () -> Unit) =
        FrameLayout(service).apply {
            contentDescription = description
            tooltipText = description
            isFocusable = true
            background = RippleDrawable(ColorStateList.valueOf(RIPPLE), null, surface(Color.WHITE))
            setOnClickListener { click() }
        }

    private fun pasteBadge(scale: Float) = text().apply {
        text = "0"
        maxLines = 1
        textSize = 10f * scale
        setTextColor(MUTED)
        fontFeatureSettings = "tnum"
    }

    private fun historyControl(description: String, click: () -> Unit, glyph: Int, glyphSize: Int, badge: TextView, stacked: Boolean) =
        control(description, click).apply {
            addView(LinearLayout(service).apply {
                orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                addView(icon(glyph, glyphSize), LinearLayout.LayoutParams(dp(glyphSize), dp(glyphSize)))
                addView(badge, LinearLayout.LayoutParams(-2, -2).apply {
                    if (stacked) topMargin = dp(3) else marginStart = dp(3)
                })
            }, FrameLayout.LayoutParams(-2, -1, Gravity.CENTER))
        }

    private fun icon(resource: Int, size: Int) = ImageView(service).apply {
        setImageResource(resource)
        maxWidth = dp(size)
        maxHeight = dp(size)
        setColorFilter(INK)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun text() = TextView(service).apply {
        setTextColor(INK)
        textSize = 13f
        gravity = Gravity.CENTER
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun progress(size: Int) = ProgressBar(service).apply {
        minimumWidth = dp(size)
        minimumHeight = dp(size)
        indeterminateTintList = ColorStateList.valueOf(ACCENT)
        visibility = View.GONE
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun surface(color: Int, stroke: Int? = null, radius: Int = 28) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1).coerceAtLeast(1), stroke)
    }

    private fun dp(value: Int) = (service.resources.displayMetrics.density * value + 0.5f).toInt()

    private class Wave(context: Context, scale: Float) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ACCENT
            strokeWidth = resources.displayMetrics.density * 2 * scale
            strokeCap = Paint.Cap.ROUND
        }
        private val samples = FloatArray(23)
        private var cursor = 0

        init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

        fun add(level: Float) {
            samples[cursor] = level
            cursor = (cursor + 1) % samples.size
            postInvalidateOnAnimation()
        }

        override fun onDraw(canvas: Canvas) {
            val center = height / 2f
            val step = width / (samples.size + 1f)
            for (index in samples.indices) {
                val x = step * (index + 1)
                val level = samples[(cursor + index) % samples.size]
                val amplitude = height * (.035f + level * .35f)
                paint.alpha = (142 + index * 4).coerceAtMost(255)
                canvas.drawLine(x, center - amplitude, x, center + amplitude, paint)
            }
        }
    }

    private companion object {
        val CAPSULE = 0xff141b24.toInt()
        val DOCK_WAVE = 0xff202d3a.toInt()
        val BORDER = 0xff364555.toInt()
        val DIVIDER = 0xff293541.toInt()
        val ACCENT = 0xff87d5ff.toInt()
        val INK = 0xfff0f5fc.toInt()
        val MUTED = 0xffa5b2c2.toInt()
        val AMBER = 0xffffd481.toInt()
        val RIPPLE = 0x315db7ff
    }
}
