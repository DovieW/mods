package com.doview.androidmods.notifications

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ModsTheme

class CatchUpActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getLongExtra(CATCH_UP_ID, 0)
        if (id <= 0) { finish(); return }
        enableEdgeToEdge()
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            ModsTheme(config?.appearance ?: "system") {
                val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
                SideEffect {
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = light
                        isAppearanceLightNavigationBars = light
                    }
                }
                Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.safeDrawingPadding()) {
                        if (config != null) NotificationScreen(config!!.notifications, null, id, ::finish) { update ->
                            mods.notices.editRules(update)
                        }
                    }
                }
            }
        }
    }
}
