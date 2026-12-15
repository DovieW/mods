package com.doview.androidmods.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/** Shared geometry for native quick menus and Compose overlays. Compact rows still have full touch targets. */
internal object OverlayDesign {
    const val ActionGap = 8
    const val CompactGap = 4
    const val ControlRadius = 14
    const val PanelRadius = 26
    const val TouchTarget = 48
    const val PrimaryHeight = 54
}

@Composable
internal fun OverlayActionRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(OverlayDesign.ActionGap.dp), content = content)
}

@Composable
internal fun OverlayActionStack(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(OverlayDesign.ActionGap.dp), content = content)
}
