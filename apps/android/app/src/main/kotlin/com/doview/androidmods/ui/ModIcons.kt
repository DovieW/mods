package com.doview.androidmods.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.core.graphics.drawable.toBitmap
import com.doview.androidmods.core.ModId
import dev.patrickgold.florisboard.R

@Composable
internal fun AppHeaderIcon() {
    val resources = LocalResources.current
    val configuration = LocalConfiguration.current
    val theme = LocalContext.current.theme
    val size = 36.dp
    val pixels = with(LocalDensity.current) { size.roundToPx() }
    val icon = remember(resources, configuration, theme, pixels) {
        resources.getDrawable(R.mipmap.mods_launcher, theme).toBitmap(pixels, pixels).asImageBitmap()
    }
    Image(icon, contentDescription = null, modifier = Modifier.size(size))
}

@Composable
internal fun ModBackButton(back: () -> Unit) {
    IconButton(onClick = back) {
        Icon(painterResource(R.drawable.mods_icon_back), contentDescription = "Back")
    }
}

@Composable
internal fun ModBadge(mod: ModId, enabled: Boolean) {
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier = Modifier.size(36.dp),
        shape = RoundedCornerShape(10.dp),
        color = if (enabled) colors.primaryContainer else colors.surfaceContainerHigh,
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(painterResource(mod.glyph), contentDescription = null, modifier = Modifier.size(21.dp),
                tint = if (enabled) colors.primary else colors.onSurfaceVariant)
        }
    }
}

private val ModId.glyph: Int
    get() = when (this) {
        ModId.DICTATION -> R.drawable.mods_icon_dictation
        ModId.INSTANT_ACTIONS -> R.drawable.mods_icon_actions
        ModId.ROTATION -> R.drawable.mods_icon_rotation
        ModId.SCREEN_TIME -> R.drawable.mods_icon_screen_time
        ModId.BRIGHTNESS -> R.drawable.mods_icon_brightness
        ModId.TAILSCALE -> R.drawable.mods_icon_vpn
        ModId.RECOVERY -> R.drawable.mods_icon_recovery
        ModId.PHONE_CONTROL -> R.drawable.mods_icon_phone_control
        ModId.OBSIDIAN -> R.drawable.mods_icon_obsidian
        ModId.BUS_REMINDER -> R.drawable.mods_icon_bus
        ModId.KEYBOARD -> R.drawable.mods_icon_keyboard
        ModId.CLIPBOARD -> R.drawable.mods_icon_clipboard
        ModId.REMOTE_SEND -> R.drawable.mods_icon_remote
        ModId.LINK_OPENING -> R.drawable.mods_icon_links
        ModId.FLASHLIGHT -> R.drawable.mods_icon_flashlight
        ModId.BLUETOOTH_HANDOFF -> R.drawable.mods_icon_headphones
        ModId.HOME_WIFI_HANDOFF -> R.drawable.mods_icon_remote
        ModId.HEADPHONES -> R.drawable.mods_icon_headphones
        ModId.SMART_DND -> R.drawable.mods_icon_dnd
        ModId.ROUTINES -> R.drawable.mods_icon_routines
        ModId.NFC_ACTIONS -> R.drawable.mods_icon_nfc
        ModId.NOTIFICATION_MANAGER -> R.drawable.mods_icon_notifications
    }
