package com.doview.androidmods.links

import android.app.AlertDialog
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.doview.androidmods.core.SiteRule
import com.doview.androidmods.core.WebLink
import com.doview.androidmods.mods
import com.doview.androidmods.ui.notice
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Only the web address crosses the boundary. Never forward caller extras, grants or flags. */
class OpenLinkActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val incoming = runCatching { incomingLink(intent) }.getOrNull()
        if (incoming == null || !mods.profilePrivacy.allowed()) {
            finish()
            return
        }
        lifecycleScope.launch {
            val (url, link) = incoming
            try {
                val routing = withTimeout(5000) { mods.config.filterNotNull().first().linkRouting }
                if (!routing.enabled) return@launch finish()
                val rule = routing.match(link)
                val target = rule?.destination ?: routing.fallback
                val choices = withContext(Dispatchers.IO) {
                    if (target == SiteRule.ASK) handlers(url)
                    else handlers(url, target).ifEmpty { handlers(url) }
                }
                if (isFinishing || !mods.profilePrivacy.allowed()) return@launch finish()
                val match = choices.firstOrNull { it.id == target }
                when {
                    match != null -> forward(url, match.id)
                    choices.isEmpty() -> unavailable()
                    else -> choose(url, link, choices, target != SiteRule.ASK)
                }
            } catch (_: Exception) {
                if (!isDestroyed) unavailable()
            }
        }
    }

    private fun choose(url: String, link: WebLink, options: List<Handler>, missing: Boolean) {
        val title = if (missing) "Destination unavailable · ${link.host}" else "Open ${link.host} with"
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(options.map { "${it.name}\n${it.id}" }.toTypedArray()) { _, index ->
                forward(url, options[index].id)
            }
            .setNegativeButton(android.R.string.cancel) { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun forward(url: String, target: String) {
        if (mods.profilePrivacy.allowed() && mods.config.value?.linkRouting?.enabled == true && target != packageName) {
            runCatching { startActivity(webIntent(url, target)) }
                .onFailure { notice("Could not open this link") }
        }
        finish()
    }

    private fun unavailable() {
        notice("No available app for this link")
        finish()
    }
}
