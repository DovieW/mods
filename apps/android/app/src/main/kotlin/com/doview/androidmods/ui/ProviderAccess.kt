package com.doview.androidmods.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.*
import com.doview.androidmods.mods
import com.doview.androidmods.settings.ProviderStore
import com.doview.androidmods.settings.ProviderUse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private data class Credential(val name: String, val store: ProviderStore, val uses: Set<ProviderUse>)

@Composable
internal fun ProviderAccess(revision: Int) {
    val context = LocalContext.current
    val store = context.mods.settings
    val scope = rememberCoroutineScope()
    var expanded by rememberSaveable { mutableStateOf(false) }
    var changed by remember { mutableIntStateOf(0) }
    var saving by remember { mutableStateOf(false) }
    LinkRow("Provider access", if (expanded) "Hide permissions" else "Allow each feature on this device") { expanded = !expanded }
    if (!expanded) return
    val sources by produceState<List<Credential>?>(null, revision, changed) {
        value = withContext(Dispatchers.IO) {
            runCatching { store.credentialSources().map { (label, item) -> Credential(label, item, item.grants()) } }
                .getOrDefault(emptyList())
        }
    }
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("New connections allow dictation only. Previous connections keep their existing access. " +
            "Allowing a feature lets it send its input to that provider. Changes apply to new requests.",
            style = MaterialTheme.typography.bodySmall)
        if (sources == null) LinearProgressIndicator()
        if (sources?.isEmpty() == true) Text("No connections available. Check Provider credentials.")
        for (credential in sources.orEmpty()) {
            Text(credential.name, style = MaterialTheme.typography.titleSmall)
            for (use in ProviderUse.entries) {
                Toggle(use.label, use in credential.uses) { enabled ->
                    if (!saving) {
                        saving = true
                        scope.launch {
                            val saved = withContext(Dispatchers.IO) {
                                runCatching { credential.store.allow(use, enabled) }.isSuccess
                            }
                            if (!saved) context.notice("Could not save this permission")
                            changed++
                            saving = false
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SuggestedModels(
    config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit,
    hasOpenAi: Boolean, hasGroq: Boolean, configuredOpenAiModel: String?,
) {
    var expanded by rememberSaveable { mutableStateOf(config.modelPreferences.isNotEmpty()) }
    LinkRow("Shared models", if (expanded) "Hide choices" else "Choose a model for this phone") { expanded = !expanded }
    if (!expanded) return
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Selecting a model replaces that choice on this device. Manage feature permissions in Provider access.",
            style = MaterialTheme.typography.bodySmall)
        val choices = config.modelPreferences.ifEmpty {
            mapOf("general" to "luna", "fast" to "groq-oss-20b", "ocr" to "gpt-5.4-nano", "transcription" to "groq-turbo")
        }
        for ((task, alias) in choices) {
            val option = sharedModels.getValue(alias)
            val ready = when (option.provider) {
                "openai" -> hasOpenAi
                "groq" -> hasGroq
                else -> false
            }
            val target = modelTarget(task, alias, configuredOpenAiModel)
            Text("$task · ${option.model}", style = MaterialTheme.typography.titleSmall)
            if (target == null) Text("No matching Android model setting", style = MaterialTheme.typography.bodySmall)
            else if (!ready) Text("Requires a saved ${option.provider} key", style = MaterialTheme.typography.bodySmall)
            else OutlinedButton(onClick = { edit(target.apply) }) { Text("Use for ${target.label}") }
        }
    }
}

internal data class ModelTarget(val label: String, val apply: (ModsConfig) -> ModsConfig)

internal fun modelTarget(task: String, alias: String, configuredOpenAiModel: String?): ModelTarget? {
    val option = sharedModels[alias]?.takeIf { task in it.tasks } ?: return null
    val provider = when (option.provider) {
        "openai" -> ActionResolverProvider.OPENAI
        "groq" -> ActionResolverProvider.GROQ
        else -> return null
    }
    fun resolver(current: ActionResolverSettings) = current.copy(
        provider = provider, model = option.model,
        tier = if (provider == current.provider) current.tier else ActionResolverTier.PROJECT,
    )
    return when (task) {
        "general", "fast" -> ModelTarget("action details") { config ->
            config.copy(instantActions = config.instantActions.copy(resolver = resolver(config.instantActions.resolver)))
        }
        "vision", "ocr" -> ModelTarget("image text recognition") { config ->
            config.copy(ocr = config.ocr.copy(resolver = resolver(config.ocr.resolver ?: config.instantActions.resolver)))
        }
        "transcription" -> {
            val fileModel = when {
                alias in setOf(DictationSettings.GROQ_FILE_MODEL, DictationSettings.GPT_FILE_MODEL) -> alias
                provider == ActionResolverProvider.OPENAI && option.model == configuredOpenAiModel -> DictationSettings.CONFIGURED_FILE_MODEL
                else -> return null
            }
            ModelTarget("file transcription") { config -> config.copy(dictation = config.dictation.selectFileModel(fileModel)) }
        }
        else -> null
    }
}
