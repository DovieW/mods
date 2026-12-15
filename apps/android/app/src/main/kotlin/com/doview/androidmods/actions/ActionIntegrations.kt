package com.doview.androidmods.actions

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import com.doview.androidmods.core.ActionCommand
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.ModId
import com.doview.androidmods.core.MonseyTrailsRoute
import com.doview.androidmods.core.ObsidianRequest
import com.doview.androidmods.obsidian.ObsidianRequestActivity
import com.doview.androidmods.mods
import com.doview.androidmods.obsidian.OBSIDIAN_QUERY
import dev.patrickgold.florisboard.app.FlorisAppActivity
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal data class ActionResult(val message: String, val openedApp: Boolean = false)

internal class ActionIntegrations(private val context: Context) {
    private val settings = mapOf(
        "settings" to Settings.ACTION_SETTINGS,
        "wi-fi" to Settings.ACTION_WIFI_SETTINGS,
        "bluetooth" to Settings.ACTION_BLUETOOTH_SETTINGS,
        "display" to Settings.ACTION_DISPLAY_SETTINGS,
        "sound" to Settings.ACTION_SOUND_SETTINGS,
        "battery" to Intent.ACTION_POWER_USAGE_SUMMARY,
    )

    @Suppress("DEPRECATION")
    suspend fun installedApps(): Map<String, Pair<String, String>> = withContext(Dispatchers.IO) {
        val pm = context.packageManager
        pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map { it.loadLabel(pm).toString() to it.activityInfo.packageName }
            .distinct()
            .groupBy { it.first.lowercase() }
            .mapNotNull { (label, matches) -> matches.singleOrNull()?.let { label to it } }
            .toMap()
    }

    suspend fun execute(
        command: ActionCommand, apps: Map<String, Pair<String, String>>, vault: String, image: ClipData? = null,
    ): ActionResult {
        if (!command.action.hasDirectIntegration) throw IOException("${command.action.title} needs a supported app integration")
        if (context.mods.config.value?.instantActions?.allows(command.action) != true) throw IOException("This action is turned off")
        val content = command.content.trim()
        require(command.action.acceptsContent(content)) {
            "The action needs more detail"
        }
        return when (command.action) {
            InstantAction.OPEN_APP -> {
                val (label, pkg) = apps[content.lowercase()] ?: error("No unique installed app named $content")
                val intent = context.packageManager.getLaunchIntentForPackage(pkg) ?: error("Could not open $label")
                launch(intent)
                ActionResult("Opened $label", openedApp = true)
            }
            InstantAction.SETTINGS -> {
                val page = CommandPhrases.setting(content) ?: error("That settings page is unavailable")
                val intent = Intent(settings.getValue(page))
                val target = intent.resolveActivityInfo(context.packageManager, 0)
                check(target != null && (target.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0) {
                    "That settings page is unavailable"
                }
                launch(intent.setClassName(target.packageName, target.name))
                ActionResult("Opened $page", openedApp = true)
            }
            InstantAction.MONSEY_TRAILS_ROUTE -> {
                val route = MonseyTrailsRoute.fromSpeech(content) ?: error("That Monsey Trails route is unavailable")
                val uri = Uri.parse("https://www.monseytrail.com/routes").buildUpon().fragment(route.section).build()
                launch(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                ActionResult("Opened Monsey Trails · ${route.title}", openedApp = true)
            }
            InstantAction.OBSIDIAN -> {
                checkObsidianEnabled()
                val uri = Uri.Builder().scheme("obsidian").authority("daily").apply {
                    if (vault.isNotBlank()) appendQueryParameter("vault", vault)
                    appendQueryParameter("append", "true")
                    appendQueryParameter("silent", "true")
                    appendQueryParameter("content", content)
                }.build()
                launch(Intent(Intent.ACTION_VIEW, uri).setPackage("md.obsidian"))
                ActionResult("Sent to your Obsidian daily note", openedApp = true)
            }
            InstantAction.FILE_OBSIDIAN, InstantAction.COPY_OBSIDIAN_LINK -> {
                checkObsidianEnabled()
                val request = ObsidianRequest.decode(content) ?: error("Obsidian needs more details")
                launch(ObsidianRequestActivity.intent(context, request, copyLink = command.action == InstantAction.COPY_OBSIDIAN_LINK))
                ActionResult(if (command.action == InstantAction.COPY_OBSIDIAN_LINK) "Choose the note to copy its link"
                    else "Review the text and choose where to file it", openedApp = true)
            }
            InstantAction.TODOIST -> todoist(content)
            InstantAction.SEARCH_OBSIDIAN -> {
                checkObsidianEnabled()
                if (context.mods.obsidian.configured.value.isNotEmpty()) {
                    launch(Intent(context, FlorisAppActivity::class.java)
                        .putExtra("screen", ModId.OBSIDIAN.id).putExtra(OBSIDIAN_QUERY, content.take(500)))
                    return ActionResult("Opened search across your Obsidian vaults", openedApp = true)
                }
                val uri = Uri.Builder().scheme("obsidian").authority("search").apply {
                    if (vault.isNotBlank()) appendQueryParameter("vault", vault)
                    appendQueryParameter("query", content)
                }.build()
                launch(Intent(Intent.ACTION_VIEW, uri).setPackage("md.obsidian"))
                ActionResult("Opened Obsidian search", openedApp = true)
            }
            InstantAction.REWRITE_SELECTION -> error("Selection edits require the original dictation editor")
            InstantAction.ANSWER_QUESTION -> error("Assistant answers are displayed in the dictation popup")
            InstantAction.CHATGPT_NEW_CHAT -> {
                val uri = Uri.Builder().scheme("https").authority("chatgpt.com").path("/").apply {
                    if (content.isNotEmpty()) appendQueryParameter("q", content)
                }.build()
                openChatGpt(uri, if (content.isEmpty()) "Opened a new ChatGPT chat" else "Opened a ChatGPT draft")
            }
            InstantAction.CHATGPT_IMAGE -> openChatGpt(Uri.parse("https://chatgpt.com/images"), "Opened ChatGPT Images")
            InstantAction.CHATGPT_VOICE -> openChatGpt(Uri.parse("https://chatgpt.com/voice"), "Started ChatGPT Voice")
            InstantAction.CHATGPT_DOTS -> openChatGpt(Uri.parse("https://chatgpt.com/dots"), "Opened ChatGPT Dots")
            InstantAction.CHATGPT_CODEX -> openChatGpt(Uri.parse("com.openai.chat://codex/open"), "Opened Codex Remote")
            InstantAction.CHATGPT_SHARE_IMAGE -> shareChatGptImage(content, image)
            InstantAction.CHATGPT_RESEARCH -> error("Deep Research has no direct integration")
        }
    }

    private fun openChatGpt(uri: Uri, message: String): ActionResult =
        launchChatGpt(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE), message)

    private fun shareChatGptImage(source: String, image: ClipData?): ActionResult {
        val uri = image?.takeIf {
            it.itemCount == 1 && it.description.hasMimeType("image/*") &&
                it.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") != true
        }?.getItemAt(0)?.uri?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT }
            ?: throw IOException(if (source == "clipboard") "No shareable image on the clipboard"
                else "No readable screenshot found")
        val mimeType = (0 until image.description.mimeTypeCount)
            .map(image.description::getMimeType).firstOrNull { it.startsWith("image/") } ?: "image/*"
        val intent = Intent(Intent.ACTION_SEND).setType(mimeType).putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData("Image", arrayOf(mimeType), ClipData.Item(uri))
        return launchChatGpt(intent, "Opened a ChatGPT draft with an image")
    }

    private fun launchChatGpt(intent: Intent, message: String): ActionResult {
        val packageName = "com.openai.chatgpt"
        intent.setPackage(packageName)
        val activity = intent.resolveActivityInfo(context.packageManager, PackageManager.MATCH_DEFAULT_ONLY)
        if (activity?.packageName != packageName || !activity.exported || !activity.enabled ||
            activity.permission?.let { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED } == true
        ) throw IOException("This version of ChatGPT does not expose that action")
        try {
            launch(intent)
        } catch (failure: ActivityNotFoundException) {
            throw IOException("This version of ChatGPT does not expose that action", failure)
        } catch (failure: SecurityException) {
            throw IOException("Android could not grant ChatGPT access to this action", failure)
        }
        return ActionResult(message, openedApp = true)
    }

    private fun launch(intent: Intent) {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun checkObsidianEnabled() {
        if (context.mods.config.value?.obsidianEnabled != true) throw IOException("The Obsidian mod is turned off")
    }

    private suspend fun todoist(content: String): ActionResult {
        val token = withContext(Dispatchers.IO) {
            context.mods.settings.todoist.takeIf { it.configured }?.read()?.token
        }.orEmpty()
        if (token.isBlank()) {
            val uri = Uri.Builder().scheme("todoist").authority("addtask")
                .appendQueryParameter("content", content).build()
            launch(Intent(Intent.ACTION_VIEW, uri).setPackage("com.todoist"))
            return ActionResult("Opened a draft in Todoist", openedApp = true)
        }
        val task = ActionCloud.post("https://api.todoist.com/api/v1/tasks/quick", token,
            buildJsonObject { put("text", content) }, "Todoist")
        if (task.string("id").isNullOrBlank()) throw IOException("Todoist did not confirm task creation")
        val due = (task["due"] as? JsonObject)?.let { it.string("string") ?: it.string("date") }
        return ActionResult(if (due == null) "Task added to Todoist" else "Task added · $due")
    }
}
