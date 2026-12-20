package dev.patrickgold.florisboard.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.doview.androidmods.core.ModId
import com.doview.androidmods.bluetooth.resumeHandoffIfReady
import com.doview.androidmods.homewifi.startHomeWifiIfReady
import com.doview.androidmods.mods
import com.doview.androidmods.obsidian.OBSIDIAN_QUERY
import com.doview.androidmods.ui.ModsRoot
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** Legacy launcher and settings component. The UI and its navigation are owned by Android Mods. */
class FlorisAppActivity : ComponentActivity() {
    private val destination = mutableStateOf<String?>(null)
    private val obsidianQuery = mutableStateOf("")

    override fun onStart() {
        super.onStart()
        lifecycleScope.launch { mods.routines.refresh() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            select(intent)
        } else {
            destination.value = savedInstanceState.getString(STATE_SCREEN)
            obsidianQuery.value = savedInstanceState.getString(STATE_OBSIDIAN_QUERY).orEmpty()
        }
        setContent {
            ModsRoot(destination.value, obsidianQuery.value) { next ->
                obsidianQuery.value = ""
                destination.value = next
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                launch {
                    mods.config.filterNotNull()
                        .map { it.bluetoothHandoffEnabled }
                        .distinctUntilChanged()
                        .collect { resumeHandoffIfReady() }
                }
                mods.config.filterNotNull()
                    .map { it.homeWifiHandoffEnabled to it.homeWifiSsid }
                    .distinctUntilChanged()
                    .collect { startHomeWifiIfReady() }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action != Intent.ACTION_MAIN || intent.data != null || intent.hasExtra("screen")) {
            select(intent)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_SCREEN, destination.value)
        outState.putString(STATE_OBSIDIAN_QUERY, obsidianQuery.value)
    }

    private fun select(intent: Intent) {
        destination.value = screen(intent)
        obsidianQuery.value = if (destination.value == ModId.OBSIDIAN.id) {
            intent.getStringExtra(OBSIDIAN_QUERY).orEmpty().take(500)
        } else ""
    }

    private fun screen(intent: Intent): String? {
        val paths = mapOf(
            "/settings/mods/rotation" to ModId.ROTATION.id,
            "/settings/mods/brightness" to ModId.BRIGHTNESS.id,
            "/settings/mods/recovery" to ModId.RECOVERY.id,
            "/settings/dictate" to ModId.DICTATION.id,
            "/settings/dictate/history" to "history",
        )
        val uri = intent.data
        if (intent.action == Intent.ACTION_VIEW && uri?.scheme == "ui" && uri.host == "florisboard") {
            return paths[uri.path]
        }
        return intent.getStringExtra("screen")?.takeIf { value -> value == "obsidian-sync" || ModId.entries.any { it.id == value } }
    }
    private companion object {
        const val STATE_SCREEN = "settings_screen"
        const val STATE_OBSIDIAN_QUERY = "settings_obsidian_query"
    }
}
