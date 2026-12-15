package com.doview.androidmods.phonecontrol

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.roundToInt

/** Owned by the accessibility service and used only on the main thread. */
internal class PhoneControlRuntime(private val service: AccessibilityService) {
    private enum class Edge { LEFT, RIGHT }

    private val session = PhoneControlSession(SystemClock::elapsedRealtime)
    val hasSession get() = session.current != null
    private val handler = Handler(Looper.getMainLooper())
    private val windows = service.getSystemService(WindowManager::class.java)
    private val refresh = Runnable { render() }
    private var view: Panel? = null
    private var edge: Edge? = null
    private val layout = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT,
    ).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        y = service.dp(8)
        title = "Phone Control"
    }

    fun command(method: String, id: String, argument: String, seconds: Int, unlocked: Boolean): String {
        val showsNotice = method == "begin" || method == "message" || method == "ask"
        if ((showsNotice || method == "claim") && !unlocked) return "screen_unavailable"
        val result = when (method) {
            "begin" -> session.begin(id, argument, seconds)
            "message" -> session.request(id, PhoneControlSession.PromptKind.MESSAGE, argument)
            "ask" -> session.request(id, PhoneControlSession.PromptKind.PERMISSION, argument)
            "status" -> session.status(id)
            "claim" -> session.claim(id, argument)
            "complete" -> session.complete(id, argument)
            "end" -> session.end(id)
            else -> return "invalid"
        }
        if (result == "message" && method == "message" || result == "permission" && method == "ask") setEdge(null)
        return if (render()) result else "overlay_unavailable"
    }

    fun close() {
        session.clear()
        handler.removeCallbacks(refresh)
        remove()
    }

    fun reposition() {
        val panel = view ?: return
        layout.y = clampY(layout.y, panel.root)
        updateLayout()
    }

    private fun render(): Boolean {
        handler.removeCallbacks(refresh)
        val current = session.current
        if (current == null) {
            close()
            return true
        }
        val now = SystemClock.elapsedRealtime()
        val phase = current.phase(now)
        val hidden = current.standalone != null && phase in TERMINAL_PROMPTS
        if (hidden) {
            remove()
        } else {
            val panel = view ?: Panel(service) { setEdge(null) }.also { added ->
                bindMotion(added.root)
                try {
                    windows.addView(added.root, layout)
                } catch (_: RuntimeException) {
                    close()
                    return false
                }
                view = added
            }
            panel.render(current, phase, edge,
                primary = {
                    when (phase) {
                        PhoneControlPhase.PAUSED -> session.resume(current.id)
                        PhoneControlPhase.MESSAGE, PhoneControlPhase.PERMISSION -> session.answer(current.id, true)
                        else -> session.pause(current.id)
                    }
                    render()
                },
                decline = { session.answer(current.id, false); render() },
            )
        }
        val next = if (phase == PhoneControlPhase.PREPARING) current.readyAt else current.expiresAt
        handler.postDelayed(refresh, (next - now).coerceAtLeast(1L))
        return true
    }

    private fun setEdge(next: Edge?) {
        if (edge == next) return
        edge = next
        layout.gravity = Gravity.TOP or when (next) {
            Edge.LEFT -> Gravity.LEFT
            Edge.RIGHT -> Gravity.RIGHT
            null -> Gravity.CENTER_HORIZONTAL
        }
        layout.x = if (next == null) 0 else service.dp(4)
        updateLayout()
        render()
    }

    private fun bindMotion(root: View) {
        val touchSlop = ViewConfiguration.get(service).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        var startY = 0
        var vertical: Boolean? = null
        root.setOnTouchListener { _, event ->
            val dx = event.rawX - downX
            val dy = event.rawY - downY
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startY = layout.y
                    vertical = null
                }
                MotionEvent.ACTION_MOVE -> {
                    if (vertical == null && maxOf(abs(dx), abs(dy)) > touchSlop) vertical = abs(dy) > abs(dx)
                    if (vertical == true) {
                        layout.y = clampY(startY + dy.roundToInt(), root)
                        updateLayout()
                    }
                }
                MotionEvent.ACTION_UP -> {
                    if (vertical != true && abs(dx) >= service.dp(48)) {
                        val target = if (dx < 0) Edge.LEFT else Edge.RIGHT
                        setEdge(if (edge == null) target else null)
                    } else if (vertical == null && abs(dx) <= touchSlop && abs(dy) <= touchSlop && edge != null) {
                        root.performClick()
                    }
                }
            }
            true
        }
    }

    private fun clampY(y: Int, root: View): Int {
        val height = service.resources.displayMetrics.heightPixels
        return y.coerceIn(service.dp(4), (height - root.height - service.dp(92)).coerceAtLeast(service.dp(4)))
    }

    private fun updateLayout() {
        view?.let { runCatching { windows.updateViewLayout(it.root, layout) } }
    }

    private fun remove() {
        val panel = view
        view = null
        edge = null
        layout.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        layout.x = 0
        layout.y = service.dp(8)
        if (panel != null) runCatching { windows.removeViewImmediate(panel.root) }
    }

    private class Panel(private val context: Context, private val expand: () -> Unit) {
        private val title = label(14, Color.WHITE).apply {
            setTypeface(typeface, Typeface.BOLD)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        private val detail = label(12, Color.rgb(197, 208, 225)).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        private val action = button(Color.rgb(173, 208, 255), Color.rgb(16, 32, 54))
        private val reject = button(Color.rgb(54, 68, 90), Color.WHITE).apply { text = "Decline" }
        private val body = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(context.dp(14), context.dp(8), context.dp(8), context.dp(8))
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(title)
                addView(detail)
            }, LinearLayout.LayoutParams(context.dp(198), LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(action, LinearLayout.LayoutParams(-1, context.dp(48)))
                addView(reject, LinearLayout.LayoutParams(-1, context.dp(48)).apply { topMargin = context.dp(4) })
            }, LinearLayout.LayoutParams(context.dp(82), LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = context.dp(8)
            })
        }
        private val arrow = label(22, Color.WHITE).apply { gravity = Gravity.CENTER }
        private val dot = View(context)
        private val tab = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            addView(arrow)
            addView(dot, LinearLayout.LayoutParams(context.dp(7), context.dp(7)).apply { bottomMargin = context.dp(5) })
        }
        val root = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            elevation = context.dp(6).toFloat()
            background = GradientDrawable().apply {
                cornerRadius = context.dp(19).toFloat()
                setColor(Color.rgb(25, 35, 52))
                setStroke(context.dp(1), Color.rgb(55, 71, 97))
            }
            addView(body)
            addView(tab, LinearLayout.LayoutParams(context.dp(46), context.dp(64)))
        }

        fun render(
            session: PhoneControlSession.Session,
            phase: PhoneControlPhase,
            edge: Edge?,
            primary: () -> Unit,
            decline: () -> Unit,
        ) {
            val heading = when (phase) {
                PhoneControlPhase.PREPARING, PhoneControlPhase.READY -> "About to use your phone"
                PhoneControlPhase.WORKING, PhoneControlPhase.ACTIVE -> "Assistant using your phone"
                PhoneControlPhase.PAUSE_REQUESTED -> "Pause requested"
                PhoneControlPhase.PAUSED -> "Paused · Your turn"
                PhoneControlPhase.MESSAGE -> "Message from assistant"
                PhoneControlPhase.PERMISSION -> "Permission requested"
                PhoneControlPhase.ACKNOWLEDGED -> "Message acknowledged"
                PhoneControlPhase.APPROVED -> "Permission granted"
                PhoneControlPhase.DECLINED -> "Permission declined"
                PhoneControlPhase.FINISHED -> "Finished"
            }
            val description = when {
                phase == PhoneControlPhase.PAUSE_REQUESTED -> "Finishing the current step"
                session.prompt != null -> session.prompt.text
                session.seconds > 0 -> "${session.purpose} · about ${formatTime(session.seconds)}"
                else -> session.purpose
            }
            if (title.text != heading) title.text = heading
            if (detail.text != description) detail.text = description
            detail.maxLines = if (session.prompt == null) 2 else 8
            action.visibility = if (phase == PhoneControlPhase.PAUSE_REQUESTED || phase == PhoneControlPhase.DECLINED) View.INVISIBLE else View.VISIBLE
            action.text = when (phase) {
                PhoneControlPhase.PAUSED -> "Resume"
                PhoneControlPhase.MESSAGE -> "Got it"
                PhoneControlPhase.PERMISSION -> "Allow"
                else -> "Pause"
            }
            action.setOnClickListener { primary() }
            reject.visibility = if (phase == PhoneControlPhase.PERMISSION) View.VISIBLE else View.GONE
            reject.setOnClickListener { decline() }
            body.visibility = if (edge == null) View.VISIBLE else View.GONE
            tab.visibility = if (edge == null) View.GONE else View.VISIBLE
            root.contentDescription = edge?.let { "$heading. Expand Phone Control." }
            if (edge == null) {
                root.setOnClickListener(null)
                root.isClickable = false
                root.isFocusable = false
            } else {
                root.isFocusable = true
                root.setOnClickListener { expand() }
                arrow.text = if (edge == Edge.LEFT) "›" else "‹"
                val color = when (phase) {
                    PhoneControlPhase.PAUSE_REQUESTED, PhoneControlPhase.MESSAGE, PhoneControlPhase.PERMISSION -> Color.rgb(255, 200, 111)
                    PhoneControlPhase.PAUSED -> Color.rgb(137, 218, 168)
                    else -> Color.rgb(173, 208, 255)
                }
                dot.background = fill(color, 5)
            }
        }

        private fun button(backgroundColor: Int, foregroundColor: Int) = Button(context).apply {
            isAllCaps = false
            setTextColor(foregroundColor)
            textSize = 13f
            setPadding(0, 0, 0, 0)
            background = fill(backgroundColor, 14)
        }

        private fun fill(color: Int, radius: Int) = GradientDrawable().apply {
            cornerRadius = context.dp(radius).toFloat()
            setColor(color)
        }

        private fun label(size: Int, color: Int) = TextView(context).apply {
            textSize = size.toFloat()
            setTextColor(color)
        }

        private fun formatTime(seconds: Int) =
            if (seconds < 60) "${seconds}s" else "${seconds / 60}m ${seconds % 60}s"
    }

    companion object {
        private val TERMINAL_PROMPTS = setOf(PhoneControlPhase.ACKNOWLEDGED, PhoneControlPhase.DECLINED, PhoneControlPhase.FINISHED)
    }
}

private fun Context.dp(value: Int) = (resources.displayMetrics.density * value).roundToInt()
