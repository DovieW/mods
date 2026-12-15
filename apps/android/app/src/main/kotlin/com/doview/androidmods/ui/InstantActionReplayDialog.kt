package com.doview.androidmods.ui

import com.doview.androidmods.settings.ProviderUse
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.actions.ActionCloud
import com.doview.androidmods.actions.ActionEvalBudget
import com.doview.androidmods.actions.isAssistantChat
import com.doview.androidmods.actions.ActionEvalCase
import com.doview.androidmods.actions.ActionEvalExpect
import com.doview.androidmods.actions.ActionEvalRecord
import com.doview.androidmods.actions.ActionEvalResult
import com.doview.androidmods.actions.ActionEvalStore
import com.doview.androidmods.actions.ActionImage
import com.doview.androidmods.actions.readActionImage
import com.doview.androidmods.actions.runActionEval
import com.doview.androidmods.core.ActionPhrase
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.history.ACTION_PHRASE
import com.doview.androidmods.history.DictationRunEntry
import com.doview.androidmods.mods
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun InstantActionReplayDialog(
    source: DictationRunEntry, speech: String, opening: String?, reply: String?, addressed: Boolean, close: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val options = remember {
        mapOf("dictate" to "Dictation", "clarify" to "Ask for clarification", "cancel" to "Cancel") +
            InstantAction.entries.associate { it.id to it.title }
    }
    var choice by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var image by remember { mutableStateOf<ActionImage?>(null) }
    var result by remember { mutableStateOf<ActionEvalResult?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val chooseImage = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            try {
                image = readActionImage(context, uri)
                if (image == null) error = "Could not read that screenshot"
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                error = "Could not read that screenshot"
            }
        }
    }

    fun runCase() {
        val action = InstantAction.entries.firstOrNull { it.id == choice }
        val expected = when (action) {
            null -> ActionEvalExpect(choice)
            InstantAction.ANSWER_QUESTION -> ActionEvalExpect("answer", action.domain.id)
            else -> ActionEvalExpect("run", action.domain.id, action.id)
        }
        val phrase = source.steps().firstOrNull { it.name == ACTION_PHRASE }?.detail ?: ActionPhrase.entries
            .firstOrNull { it != ActionPhrase.CUSTOM && CommandPhrases.addressedCommand(speech, it.label) != null }?.label
            ?: ActionPhrase.TAKE_ACTION.label
        val test = ActionEvalCase("replay-${source.id}", "Failed run replay", speech, expected,
            target = action?.id ?: choice, reply = reply, openingText = opening, requireActionPhrase = addressed,
            inAssistantChat = isAssistantChat(source.appPackage), activationPhrase = phrase)
        val attached = image
        busy = true
        error = null
        result = null
        scope.launch {
            try {
                val app = context.mods
                val settings = checkNotNull(app.config.value).instantActions
                val resolverSettings = settings.resolver
                val (openAi, resolver) = withContext(Dispatchers.IO) {
                    app.settings.readOpenAi(ProviderUse.ACTIONS) to app.settings.readActionResolver(resolverSettings)
                }
                if (!openAi.openAi || openAi.token.isBlank() || resolver == null) {
                    error = "Configure OpenAI and the action details provider before running this eval"
                    return@launch
                }
                val started = Instant.now().toString()
                val evaluation = runActionEval(listOf(test), openAi, ActionEvalBudget(), resolver, attached, settings) {}
                withContext(Dispatchers.IO) {
                    ActionEvalStore(context.applicationContext).save(ActionEvalRecord(
                        UUID.randomUUID().toString(), started, "Failed run replay", ActionCloud.ROUTING_MODEL,
                        listOf(test), evaluation, finished = true,
                        resolverSetup = resolver.label,
                        imageContext = attached != null,
                    ))
                }
                result = evaluation.results.singleOrNull()
                if (result == null) error = "No result returned"
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                error = "Could not complete the eval"
            } finally {
                busy = false
            }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        title = { Text("Evaluate this run") },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Replays the saved speech through routing and resolution. It uses model requests and reports what would happen.")
                ActionEvalMenu(options[choice] ?: "Expected outcome", options, enabled = !busy) { choice = it }
                TextButton(onClick = {
                    chooseImage.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                }, enabled = !busy) { Text(if (image == null) "Attach a screenshot" else "Replace screenshot") }
                if (image != null) TextButton(onClick = { image = null }, enabled = !busy) { Text("Remove screenshot") }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                result?.let { item ->
                    Text(if (item.failures.isEmpty()) "Matched the expected outcome" else "Different from the expected outcome",
                        style = MaterialTheme.typography.titleSmall)
                    item.actual.openingRoute?.let { Text("Opening decision · $it") }
                    Text(listOfNotNull(item.actual.kind, item.actual.domain, item.actual.action).joinToString(" · "))
                    item.actual.question?.let {
                        Text("Interpreted question", style = MaterialTheme.typography.labelLarge)
                        Text(it)
                    }
                    item.actual.content?.let { Text(it) }
                    item.failures.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
                    Text("${item.requests} model requests · Saved in Evals", style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = { TextButton(onClick = ::runCase, enabled = choice.isNotBlank() && !busy) { Text("Run this case") } },
        dismissButton = { TextButton(onClick = close, enabled = !busy) { Text("Close") } },
    )
}
