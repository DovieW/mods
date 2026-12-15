package com.doview.androidmods.quickactions

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.Window
import android.view.WindowInsets
import android.view.WindowManager
import com.doview.androidmods.mods
import kotlin.math.abs
import kotlin.math.roundToInt

internal class QuickDockPosition(
    private val context: Context,
    private val window: Window,
    private val frame: View,
    handle: View,
    private val widthDp: Int = 108,
) {
    private val manager = context.getSystemService(WindowManager::class.java)
    private val settings get() = context.mods.settings
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var drag: Drag? = null
    private var bounds = Bounds(0, 0, 0, 0)

    private data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int)

    private data class Drag(
        val touchX: Float, val touchY: Float, val startX: Int, val startY: Int, var moving: Boolean = false,
    )

    init { bind(handle) }

    @SuppressLint("RtlHardcoded") // Drag coordinates use the physical top-left pixel of the display.
    fun restore() {
        drag = null
        val margin = dp(12)
        val display = context.resources.displayMetrics
        var screenWidth = display.widthPixels
        var screenHeight = display.heightPixels
        var left = margin
        var top = margin
        var rightInset = margin
        var bottomInset = margin
        if (Build.VERSION.SDK_INT >= 30) {
            val metrics = manager.currentWindowMetrics
            val bars = metrics.windowInsets.getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
            )
            screenWidth = metrics.bounds.width()
            screenHeight = metrics.bounds.height()
            left += bars.left
            top += bars.top
            rightInset += bars.right
            bottomInset += bars.bottom
        }
        val preferredWidth = dp((widthDp * context.resources.configuration.fontScale.coerceIn(1f, 1.5f)).roundToInt())
        val width = minOf(preferredWidth, (screenWidth - left - rightInset).coerceAtLeast(1))
        val availableHeight = (screenHeight - top - bottomInset).coerceAtLeast(1)
        frame.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(availableHeight, View.MeasureSpec.AT_MOST),
        )
        val right = (screenWidth - rightInset - width).coerceAtLeast(left)
        bounds = Bounds(if (widthDp == 108) left else right, top, right,
            (screenHeight - bottomInset - frame.measuredHeight).coerceAtLeast(top))
        val saved = settings.quickDockPosition()
        window.attributes = window.attributes.apply {
            gravity = Gravity.TOP or Gravity.LEFT
            if (Build.VERSION.SDK_INT >= 30) {
                fitInsetsTypes = 0
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            }
            this.width = width
            height = WindowManager.LayoutParams.WRAP_CONTENT
            x = saved?.let { bounds.left + ((bounds.right - bounds.left) * it.x).roundToInt() } ?: bounds.right
            y = saved?.let { bounds.top + ((bounds.bottom - bounds.top) * it.y).roundToInt() }
                ?: (bounds.bottom - dp(52)).coerceAtLeast(bounds.top)
        }
    }

    private fun bind(handle: View) {
        handle.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> drag = window.attributes.let {
                    Drag(event.rawX, event.rawY, it.x, it.y)
                }
                MotionEvent.ACTION_MOVE -> drag?.let {
                    val dx = event.rawX - it.touchX
                    val dy = event.rawY - it.touchY
                    if (abs(dx) > slop || abs(dy) > slop) it.moving = true
                    if (it.moving) move(it.startX + dx.roundToInt(), it.startY + dy.roundToInt())
                }
                MotionEvent.ACTION_UP -> {
                    if (drag?.moving == true) {
                        val attrs = window.attributes
                        settings.saveQuickDockPosition(
                            (attrs.x - bounds.left).toFloat() / (bounds.right - bounds.left).coerceAtLeast(1),
                            (attrs.y - bounds.top).toFloat() / (bounds.bottom - bounds.top).coerceAtLeast(1),
                        )
                    } else if (drag != null) view.performClick()
                    drag = null
                }
                MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> {
                    drag?.takeIf { it.moving }?.let { move(it.startX, it.startY) }
                    drag = null
                }
            }
            true
        }
    }

    private fun move(x: Int, y: Int) {
        val attrs = window.attributes
        val left = x.coerceIn(bounds.left, bounds.right)
        val top = y.coerceIn(bounds.top, bounds.bottom)
        if (attrs.x == left && attrs.y == top) return
        attrs.x = left
        attrs.y = top
        window.attributes = attrs
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
}
