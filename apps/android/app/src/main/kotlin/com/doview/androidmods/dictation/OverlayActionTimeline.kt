package com.doview.androidmods.dictation

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.doview.androidmods.actions.ActionProgress
import kotlin.math.roundToInt

internal class OverlayActionTimeline(context: Context) {
    private val density = context.resources.displayMetrics.density
    private fun dp(size: Int) = (size * density).roundToInt()
    private val rowSize = dp(25)
    private val rows = LinkedHashMap<Any, TextView>()
    private val list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    val view = ScrollView(context).apply {
        isFillViewport = false
        isVerticalScrollBarEnabled = true
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        addView(list, FrameLayout.LayoutParams(-1, -2))
    }
    val height get() = minOf(rows.size, 5) * rowSize

    fun update(event: ActionProgress) {
        val chip = rows[event.id] ?: TextView(view.context).apply {
            val followTail = !view.canScrollVertically(1)
            textSize = 11f
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), 0, dp(8), 0)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            includeFontPadding = false
            rows[event.id] = this
            list.addView(this, LinearLayout.LayoutParams(-1, dp(22)).apply { bottomMargin = dp(3) })
            if (followTail) view.post { view.smoothScrollTo(0, list.height) }
        }
        val (indicator, tone, fill) = when (event.state) {
            ActionProgress.State.RUNNING -> Triple("●", 0xffa3e0ff.toInt(), 0xff19415a.toInt())
            ActionProgress.State.DONE -> Triple("✓", 0xffc6d0de.toInt(), 0xff202a36.toInt())
            ActionProgress.State.WAITING -> Triple("?", 0xffffd48b.toInt(), 0xff433222.toInt())
            ActionProgress.State.FAILED -> Triple("!", 0xffffb7b4.toInt(), 0xff482b30.toInt())
        }
        chip.text = "$indicator  ${event.label}"
        chip.contentDescription = "${event.label}. ${when (event.state) {
            ActionProgress.State.RUNNING -> "In progress"
            ActionProgress.State.DONE -> "Completed"
            ActionProgress.State.WAITING -> "Waiting for input"
            ActionProgress.State.FAILED -> "Interrupted"
        }}"
        chip.setTextColor(tone)
        chip.background = GradientDrawable().apply { setColor(fill); cornerRadius = dp(11).toFloat() }
    }
}
