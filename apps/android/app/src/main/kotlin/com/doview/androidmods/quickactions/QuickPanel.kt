package com.doview.androidmods.quickactions

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.doview.androidmods.ui.OverlayDesign
import com.doview.androidmods.ui.modsPalette
import dev.patrickgold.florisboard.R

internal class QuickPanel(private val context: Context) {
    private val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
        Configuration.UI_MODE_NIGHT_YES
    private val palette = modsPalette(dark)
    private val panelFill = palette.panel
    private val surface = palette.control
    private val border = palette.outline
    private val ink = palette.foreground
    private val secondary = palette.muted
    private val accent = palette.accent
    private val actionInk = palette.action
    private val accentSurface = palette.selection
    private val onAccent = palette.onAccent
    private val danger = palette.error
    private val ripple = ColorStateList.valueOf(accent and 0x24FFFFFF)

    fun frame(title: String, back: (() -> Unit)?, close: () -> Unit, extra: View? = null): LinearLayout = column().apply {
        background = shape(panelFill, OverlayDesign.PanelRadius, border)
        elevation = dp(12).toFloat()
        setPadding(dp(16), dp(12), dp(16), dp(16))
        val bar = row()
        if (back != null) bar.addView(iconButton(R.drawable.mods_icon_back, "Back", click = back),
            LinearLayout.LayoutParams(dp(OverlayDesign.TouchTarget), dp(OverlayDesign.TouchTarget)))
        bar.addView(text(title, 23, ink, strong = true).apply {
            setPadding(if (back != null) dp(10) else dp(3), 0, dp(6), 0)
            accessibilityHeading()
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        if (extra != null) bar.addView(extra, LinearLayout.LayoutParams(dp(OverlayDesign.TouchTarget), dp(OverlayDesign.TouchTarget)).apply { marginEnd = dp(OverlayDesign.ActionGap) })
        bar.addView(iconButton(R.drawable.mods_overlay_close, "Close", click = close),
            LinearLayout.LayoutParams(dp(OverlayDesign.TouchTarget), dp(OverlayDesign.TouchTarget)))
        addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12) })
    }

    fun iconButton(icon: Int, description: String, accented: Boolean = false, click: () -> Unit) = ImageButton(context).apply {
        setImageResource(icon)
        imageTintList = enabledTint(if (accented) actionInk else ink)
        background = touch(if (accented) accentSurface else surface, OverlayDesign.ControlRadius, border)
        setPadding(dp(13), dp(13), dp(13), dp(13))
        contentDescription = description
        setOnClickListener { click() }
    }

    fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    fun dock(handle: View, buttons: List<Button>) = column().apply {
        background = shape(panelFill, OverlayDesign.PanelRadius, border)
        setPadding(dp(8), 0, dp(8), dp(8))
        addView(handle, LinearLayout.LayoutParams(MATCH_PARENT, dp(32)))
        buttons.forEach { addStackAction(this, it) }
    }

    fun dockHandle() = FrameLayout(context).apply {
        addView(View(context).apply { background = shape(secondary, 2) },
            FrameLayout.LayoutParams(dp(24), dp(4), Gravity.CENTER))
    }

    fun dockButton(label: String, icon: Int, click: () -> Unit) =
        action(label, click = click).apply {
            gravity = Gravity.CENTER
            setTextColor(enabledTint(ink))
            textSize = 13f
            minHeight = dp(72)
            setPadding(dp(4), dp(10), dp(4), dp(10))
            compoundDrawablePadding = dp(6)
            val glyph = context.getDrawable(icon)?.mutate()
            glyph?.apply {
                setBounds(0, 0, dp(24), dp(24))
                setTintList(enabledTint(actionInk))
            }
            setCompoundDrawables(null, glyph, null, null)
        }

    fun row() = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
    }

    fun scroll(content: LinearLayout) = object : ScrollView(context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val max = minOf(dp(380), (resources.displayMetrics.heightPixels * .50f).toInt())
            val available = View.MeasureSpec.getSize(heightMeasureSpec)
            val height = if (View.MeasureSpec.getMode(heightMeasureSpec) == View.MeasureSpec.UNSPECIFIED) max else minOf(max, available)
            super.onMeasure(widthMeasureSpec, View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST))
        }
    }.apply {
        isVerticalScrollBarEnabled = false
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        addView(content, android.widget.FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    fun addCard(parent: LinearLayout, title: String, icon: Int, highlighted: Boolean = false,
        compact: Boolean = false,
        click: () -> Unit,
    ): ImageView {
        val thumbnail = ImageView(context)
        val card = row().apply {
            background = touch(if (highlighted) accentSurface else surface, 17)
            isFocusable = true
            minimumHeight = dp(if (compact) 48 else 64)
            setPadding(dp(8), dp(if (compact) 4 else 10), dp(8), dp(if (compact) 4 else 10))
            addView(thumbnail.apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                setImageResource(icon)
                imageTintList = ColorStateList.valueOf(accent)
                background = shape(if (highlighted) panelFill else accentSurface, 12)
                setPadding(dp(9), dp(9), dp(9), dp(9))
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(dp(40), dp(40)))
            addView(text(title, 16, ink, strong = true).apply {
                setPadding(dp(12), 0, dp(10), 0)
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(text("›", 24, accent).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO })
            setOnClickListener { click() }
        }
        parent.addView(card, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(if (compact) OverlayDesign.CompactGap else OverlayDesign.ActionGap) })
        return thumbnail
    }

    /** Always add standalone actions through this helper so adjacent hit areas stay distinct. */
    fun imageTile(description: String, click: () -> Unit) = ImageView(context).apply {
        contentDescription = description
        scaleType = ImageView.ScaleType.CENTER_CROP
        setImageResource(R.drawable.mods_overlay_image)
        imageTintList = ColorStateList.valueOf(secondary)
        background = shape(surface, OverlayDesign.ControlRadius)
        foreground = RippleDrawable(ripple, null, shape(Color.WHITE, OverlayDesign.ControlRadius))
        clipToOutline = true
        setOnClickListener { click() }
        isFocusable = true
    }

    fun addImageRow(parent: LinearLayout, tiles: List<ImageView>) {
        require(tiles.size in 1..3)
        parent.addView(row().apply {
            repeat(3) { index ->
                val tile = tiles.getOrNull(index) ?: View(context)
                addView(tile, LinearLayout.LayoutParams(0, dp(78), 1f).apply {
                    if (index > 0) marginStart = dp(OverlayDesign.ActionGap)
                })
            }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
            bottomMargin = dp(OverlayDesign.ActionGap)
        })
    }

    fun addStackAction(parent: LinearLayout, button: Button) {
        parent.addView(button, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
            if (parent.childCount > 0) topMargin = dp(OverlayDesign.ActionGap)
        })
    }

    fun addActions(parent: LinearLayout, vararg buttons: Button) {
        val bar = row()
        buttons.forEachIndexed { index, button ->
            bar.addView(button, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
                if (index > 0) marginStart = dp(OverlayDesign.ActionGap)
            })
        }
        parent.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(OverlayDesign.ActionGap) })
    }

    fun action(label: String, primary: Boolean = false, destructive: Boolean = false, click: () -> Unit) =
        Button(context).apply {
            text = label
            isAllCaps = false
            textSize = 14f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(enabledTint(if (primary) onAccent else if (destructive) danger else actionInk))
            background = touch(if (primary) accent else surface, OverlayDesign.ControlRadius)
            stateListAnimator = null
            minWidth = 0
            minimumWidth = 0
            minHeight = dp(OverlayDesign.TouchTarget)
            minimumHeight = dp(OverlayDesign.TouchTarget)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            setOnClickListener { click() }
        }

    fun section(title: String) = text(title, 13, secondary, strong = true).apply {
        accessibilityHeading()
        setPadding(dp(4), dp(5), dp(4), dp(7))
    }

    fun note(message: String) = text(message, 15, secondary).apply {
        background = shape(surface, 16)
        setPadding(dp(14), dp(14), dp(14), dp(14))
    }

    fun preview(message: String) = text(message, 16, ink).apply {
        background = shape(surface, 16)
        setPadding(dp(14), dp(14), dp(14), dp(14))
        setLineSpacing(dp(3).toFloat(), 1f)
    }

    fun imagePreview() = ImageView(context).apply {
        contentDescription = "Clipboard image preview"
        background = shape(surface, 16)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(216))
        setPadding(dp(8), dp(8), dp(8), dp(8))
        scaleType = ImageView.ScaleType.FIT_CENTER
    }

    private fun text(value: String, size: Int, tint: Int, strong: Boolean = false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(tint)
        if (strong) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun TextView.accessibilityHeading() {
        if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
    }

    private fun enabledTint(color: Int) = ColorStateList(
        arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
        intArrayOf((ink and 0x00ffffff) or 0x61000000, color),
    )

    private fun touch(fill: Int, radius: Int, outline: Int? = null) =
        RippleDrawable(ripple, shape(fill, radius, outline), shape(Color.WHITE, radius))

    private fun shape(fill: Int, radius: Int, outline: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (outline != null) setStroke(dp(1), outline)
    }

    fun dp(value: Int) = (value * context.resources.displayMetrics.density + .5f).toInt()
}
