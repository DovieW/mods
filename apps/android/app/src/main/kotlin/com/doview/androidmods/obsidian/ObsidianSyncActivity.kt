package com.doview.androidmods.obsidian

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ModsTheme

// A link may be sent by any app. It can only display this confirmation screen.
// The vault, repository and persisted grants are always chosen inside Android Mods.
internal fun syncRequest(intent: Intent): Boolean {
    val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
    return intent.action == Intent.ACTION_VIEW && intent.dataString == "androidmods://obsidian/sync" &&
        intent.flags and grants == 0 && intent.clipData == null && intent.selector == null && intent.type == null
}

internal class ObsidianSyncActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!syncRequest(intent)) {
            finish()
            return
        }
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            val client = mods.nativeVaults
            val vaults by client.vaults.collectAsStateWithLifecycle()
            val progress by client.progress.collectAsStateWithLifecycle()
            val notice by client.notice.collectAsStateWithLifecycle()
            ModsTheme {
                Scaffold(topBar = { TopAppBar(title = { Text("Obsidian sync") }, actions = {
                    TextButton({ finish() }) { Text("Close") }
                }) }) { padding ->
                    LazyColumn(Modifier.padding(padding)) {
                        when {
                            config?.obsidianEnabled != true -> item { ListItem({ Text("Enable Obsidian in Android Mods first.") }) }
                            vaults.isEmpty() -> item { ListItem({ Text("Connect a vault in Android Mods first.") }) }
                            else -> {
                                item { ListItem({ Text(progress ?: notice ?: "Choose a vault to sync with GitHub.") }) }
                                items(vaults, key = { it.id }) { item ->
                                    ListItem({ Text(item.name) }, supportingContent = { Text(item.repository) },
                                        trailingContent = {
                                            Button({ client.sync(item) }, enabled = progress == null) { Text("Sync") }
                                        })
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
