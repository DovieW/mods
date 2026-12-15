package com.doview.androidmods.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// UI colors from GitHub Theme 6.5.0 for VS Code (MIT), with roles mapped to Material 3.
// https://github.com/primer/github-vscode-theme
internal data class ModsPalette(
    val background: Int,
    val panel: Int,
    val control: Int,
    val outline: Int,
    val foreground: Int,
    val muted: Int,
    val accent: Int,
    val action: Int,
    val selection: Int,
    val onAccent: Int,
    val error: Int,
    val errorContainer: Int,
)

private val githubDark = ModsPalette(
    background = 0xff0d1117.toInt(), panel = 0xff161b22.toInt(), control = 0xff282e33.toInt(),
    outline = 0xff30363d.toInt(), foreground = 0xffe6edf3.toInt(), muted = 0xffa5afbd.toInt(),
    accent = 0xff2f81f7.toInt(), action = 0xff79c0ff.toInt(), selection = 0xff193456.toInt(), onAccent = 0xff0d1117.toInt(),
    error = 0xfff85149.toInt(), errorContainer = 0xff3b171a.toInt(),
)

private val githubLight = ModsPalette(
    background = 0xffffffff.toInt(), panel = 0xfff6f8fa.toInt(), control = 0xffebecf0.toInt(),
    outline = 0xffd0d7de.toInt(), foreground = 0xff1f2328.toInt(), muted = 0xff57606a.toInt(),
    accent = 0xff0969da.toInt(), action = 0xff0550ae.toInt(), selection = 0xffddf4ff.toInt(), onAccent = 0xffffffff.toInt(),
    error = 0xffcf222e.toInt(), errorContainer = 0xffffebe9.toInt(),
)

internal fun modsPalette(dark: Boolean) = if (dark) githubDark else githubLight

private fun githubScheme(dark: Boolean) = (if (dark) darkColorScheme() else lightColorScheme()).let { base ->
    val palette = modsPalette(dark)
    val accent = Color(palette.accent)
    val action = Color(palette.action)
    val background = Color(palette.background)
    val panel = Color(palette.panel)
    val control = Color(palette.control)
    val foreground = Color(palette.foreground)
    val muted = Color(palette.muted)
    val onAccent = Color(palette.onAccent)
    val selected = Color(palette.selection)
    val outline = Color(palette.outline)
    base.copy(
        primary = accent, onPrimary = onAccent, primaryContainer = selected, onPrimaryContainer = foreground,
        inversePrimary = Color(modsPalette(!dark).accent), primaryFixed = selected, primaryFixedDim = accent,
        onPrimaryFixed = foreground, onPrimaryFixedVariant = foreground,
        secondary = action, onSecondary = background, secondaryContainer = selected, onSecondaryContainer = foreground,
        secondaryFixed = control, secondaryFixedDim = outline, onSecondaryFixed = foreground, onSecondaryFixedVariant = foreground,
        tertiary = accent, onTertiary = onAccent, tertiaryContainer = selected, onTertiaryContainer = foreground,
        tertiaryFixed = selected, tertiaryFixedDim = accent, onTertiaryFixed = foreground, onTertiaryFixedVariant = foreground,
        background = background, onBackground = foreground, surface = background, onSurface = foreground,
        surfaceVariant = control, onSurfaceVariant = muted, surfaceTint = Color.Transparent,
        surfaceDim = background, surfaceBright = panel, surfaceContainerLowest = background, surfaceContainerLow = panel,
        surfaceContainer = panel, surfaceContainerHigh = control, surfaceContainerHighest = control,
        outline = muted, outlineVariant = outline,
        inverseSurface = Color(modsPalette(!dark).background), inverseOnSurface = Color(modsPalette(!dark).foreground),
        error = Color(palette.error), onError = onAccent, errorContainer = Color(palette.errorContainer), onErrorContainer = foreground,
    )
}

private val darkScheme = githubScheme(dark = true)
private val lightScheme = githubScheme(dark = false)

@Composable
internal fun ModsTheme(appearance: String = "system", content: @Composable () -> Unit) {
    val dark = appearance == "dark" || (appearance == "system" && isSystemInDarkTheme())
    MaterialTheme(colorScheme = if (dark) darkScheme else lightScheme, content = content)
}
