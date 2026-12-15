package com.doview.androidmods.obsidian

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.Box
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ModsTheme

class ObsidianShareActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shared = SharedCapture.from(this, intent)
        if (shared == null) {
            Toast.makeText(this, "This share has no readable text or attachments.", Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            val unavailable by mods.settingsUnavailable.collectAsStateWithLifecycle()
            ModsTheme {
                Scaffold(topBar = { TopAppBar(title = { Text("File in Obsidian") }) }) { padding ->
                    Box(Modifier.padding(padding)) {
                        val current = config
                        if (current != null) ObsidianScreen(current.obsidianEnabled, shared = shared, onClose = ::finish)
                        else Text(if (unavailable) "Android Mods settings could not be opened." else "Opening vault settings…")
                    }
                }
            }
        }
    }
}
