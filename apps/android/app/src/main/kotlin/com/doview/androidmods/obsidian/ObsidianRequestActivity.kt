package com.doview.androidmods.obsidian

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.ObsidianRequest
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ModsTheme

internal class ObsidianRequestActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val copyLink = intent.getBooleanExtra("copy_link", false)
        val vault = intent.getStringExtra("vault").orEmpty().take(200)
        val query = intent.getStringExtra("note").orEmpty().take(500)
        val share = if (copyLink) null else SharedCapture(intent.getStringExtra("text").orEmpty().take(2600),
            emptyList(), "text/plain")
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            val unavailable by mods.settingsUnavailable.collectAsStateWithLifecycle()
            ModsTheme {
                Scaffold(topBar = { TopAppBar(title = { Text(if (copyLink) "Copy Obsidian note link" else "File in Obsidian") }) }) {
                    Box(Modifier.padding(it)) {
                        val current = config
                        if (current != null) ObsidianScreen(current.obsidianEnabled, initialQuery = query,
                            initialVault = vault, shared = share, copyOnly = copyLink, onClose = ::finish)
                        else Text(if (unavailable) "Vault settings couldn’t open." else "Opening vault settings…")
                    }
                }
            }
        }
    }

    companion object {
        fun intent(context: Context, request: ObsidianRequest, copyLink: Boolean) =
            Intent(context, ObsidianRequestActivity::class.java).putExtra("copy_link", copyLink)
                .putExtra("vault", request.vault).putExtra("note", request.note).putExtra("text", request.text)
    }
}
