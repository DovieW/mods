package com.doview.androidmods.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.FileModelProvider
import com.doview.androidmods.core.SavedFileModel
import com.doview.androidmods.dictation.Transcriber
import com.doview.androidmods.mods
import com.doview.androidmods.settings.ProviderConfig
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun ModelsAndProvidersScreen(
    settings: DictationSettings,
    edit: ((DictationSettings) -> DictationSettings) -> Unit,
    resolver: ActionResolverSettings,
    editResolver: (ActionResolverSettings) -> Unit,
    showActionDetailsFirst: Boolean,
    config: com.doview.androidmods.core.ModsConfig,
    editConfig: ((com.doview.androidmods.core.ModsConfig) -> com.doview.androidmods.core.ModsConfig) -> Unit,
) {
    val store = LocalContext.current.mods.settings
    var refresh by remember { mutableIntStateOf(0) }
    val initial by produceState<Triple<ProviderConfig, Boolean, Boolean>?>(null, refresh) {
        value = withContext(Dispatchers.IO) {
            val provider = runCatching { store.provider.read() }
                .getOrDefault(ProviderConfig(ProviderConfig.OPENAI_ENDPOINT, "gpt-4o-mini-transcribe", ""))
            val openAiSaved = runCatching { store.hasOpenAiKey(provider) }.getOrDefault(false)
            Triple(provider, store.groqConfigured, openAiSaved)
        }
    }
    val (provider, groqSaved, openAiSaved) = initial ?: run {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    var showCredentials by rememberSaveable { mutableStateOf(false) }
    var showActionDetails by rememberSaveable(showActionDetailsFirst) { mutableStateOf(showActionDetailsFirst) }
    var showHints by rememberSaveable { mutableStateOf(false) }
    var editing by remember { mutableStateOf<SavedFileModel?>(null) }
    var modelDialog by remember { mutableStateOf(false) }

    LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
        item("model-role") {
            Row(Modifier.selectableGroup().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!showActionDetails, { showActionDetails = false }, { Text("Dictation") })
                FilterChip(showActionDetails, { showActionDetails = true }, { Text("Action details") })
            }
        }
        if (showActionDetails) {
            item("action-model") {
                ActionDetailsModel(resolver, provider, groqSaved, openAiSaved, store.legacyActionResolverConfigured, editResolver)
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
            }
        } else {
            item("live") {
                Toggle("Live transcription", settings.liveTranscription) { value -> edit { it.copy(liveTranscription = value) } }
                Text("Live uses OpenAI while you speak. Your file model is used for file transcription and fallback.",
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            item("replay-speed") {
                ListItem(
                    headlineContent = { Text("Double-speed Live replay") },
                    supportingContent = { Text("Stream saved recordings at 2× from History and in Live evals.") },
                    trailingContent = {
                        Switch(settings.liveReplaySpeed == 2, onCheckedChange = { enabled ->
                            edit { it.copy(liveReplaySpeed = if (enabled) 2 else 1) }
                        })
                    },
                )
            }
            item("file-heading") {
                HorizontalDivider(Modifier.padding(vertical = 12.dp))
                Text("File model", Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.titleMedium)
            }
            items(fileModelOptions(settings, provider, groqSaved, openAiSaved), key = FileModelOption::id) { option ->
                val saved = settings.savedFileModels.firstOrNull { it.id == option.id }
                FileModelChoice(
                    option, selected = settings.fileModelId == option.id,
                    onSelect = { edit { it.selectFileModel(option.id) } },
                    onEdit = saved?.let { model -> { editing = model; modelDialog = true } },
                )
            }
            item("add") {
                TextButton(onClick = { editing = null; modelDialog = true }) { Text("Add model") }
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
            }
        }
        item("provider-access", "permissions") { ProviderAccess(refresh) }
        item("shared-models", "suggestions") {
            SuggestedModels(config, editConfig, openAiSaved, groqSaved, provider.model.takeIf { provider.openAi })
        }
        item("credentials") {
            LinkRow("Provider credentials", if (showCredentials) "Hide" else "Show") { showCredentials = !showCredentials }
            if (showCredentials) ProviderCredentials(provider, groqSaved, openAiSaved) { refresh++ }
        }
        if (!showActionDetails) {
            item("hints") {
                LinkRow("Language and vocabulary", if (showHints) "Hide" else "Show") { showHints = !showHints }
                if (showHints) {
                    var language by remember(settings.language) { mutableStateOf(settings.language) }
                    var words by remember(settings.vocabulary) { mutableStateOf(settings.vocabulary) }
                    OutlinedTextField(language, { language = it }, Modifier.fillMaxWidth(),
                        label = { Text("Language code (optional)") }, singleLine = true)
                    OutlinedTextField(words, { words = it.take(16_000) }, Modifier.fillMaxWidth(),
                        label = { Text("Custom vocabulary") }, minLines = 2)
                    TextButton(onClick = { edit { it.copy(language = language.trim(), vocabulary = words) } }) {
                        Text("Save language and vocabulary")
                    }
                }
            }
            item("skip-silence") {
                Toggle("Skip silent recordings", settings.skipSilence) { value -> edit { it.copy(skipSilence = value) } }
            }
        }
    }
    if (modelDialog) {
        val current = editing
        FileModelDialog(current, onClose = { modelDialog = false }, onSave = { model ->
            edit {
                val models = it.savedFileModels
                it.copy(savedFileModels = if (current == null) models + model
                    else models.map { saved -> if (saved.id == model.id) model else saved })
            }
            modelDialog = false
        }, onRemove = {
            if (current != null) edit {
                val selection = if (it.fileModelId == current.id) it.selectFileModel(DictationSettings.CONFIGURED_FILE_MODEL) else it
                selection.copy(savedFileModels = it.savedFileModels.filterNot { saved -> saved.id == current.id })
            }
            modelDialog = false
        })
    }
}

internal data class FileModelOption(val id: String, val title: String, val detail: String, val available: Boolean)

internal fun fileModelOptions(
    settings: DictationSettings,
    provider: ProviderConfig,
    groqSaved: Boolean,
    openAi: Boolean = provider.openAi && provider.ready,
): List<FileModelOption> {
    return buildList {
        add(FileModelOption(DictationSettings.CONFIGURED_FILE_MODEL, provider.model, "Configured provider · File", true))
        add(FileModelOption(DictationSettings.GPT_FILE_MODEL, "GPT-Transcribe",
            if (openAi) "OpenAI · File" else "Requires OpenAI credentials", openAi))
        add(FileModelOption(DictationSettings.GROQ_FILE_MODEL, "Whisper Large V3 Turbo",
            if (groqSaved) "Groq · File" else "Requires a Groq API key", groqSaved))
        settings.savedFileModels.forEach { model ->
            val groq = model.provider == FileModelProvider.GROQ
            add(FileModelOption(model.id, model.model,
                if (groq && !groqSaved) "Requires a Groq API key" else "${model.provider.title} · File",
                !groq || groqSaved))
        }
    }.distinctBy(FileModelOption::id)
}

@Composable
internal fun FileModelChoice(
    model: FileModelOption,
    selected: Boolean,
    onSelect: () -> Unit,
    onEdit: (() -> Unit)? = null,
) {
    ListItem(
        modifier = Modifier.selectable(selected, enabled = model.available, role = Role.RadioButton, onClick = onSelect),
        leadingContent = { RadioButton(selected = selected, onClick = null, enabled = model.available) },
        headlineContent = { Text(model.title) },
        supportingContent = { Text(model.detail) },
        trailingContent = onEdit?.let { edit -> { TextButton(onClick = edit) { Text("Edit") } } },
    )
}

@Composable
private fun FileModelDialog(
    existing: SavedFileModel?,
    onClose: () -> Unit,
    onSave: (SavedFileModel) -> Unit,
    onRemove: () -> Unit,
) {
    var model by remember(existing) { mutableStateOf(existing?.model.orEmpty()) }
    var source by remember(existing) { mutableStateOf(existing?.provider ?: FileModelProvider.CONFIGURED) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(if (existing == null) "Add file model" else "Edit file model") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(model, { model = it }, label = { Text("Model ID") }, singleLine = true)
                Column(Modifier.selectableGroup()) {
                    FileModelProvider.entries.forEach { option ->
                        ListItem(
                            modifier = Modifier.selectable(source == option, role = Role.RadioButton, onClick = { source = option }),
                            leadingContent = { RadioButton(source == option, onClick = null) },
                            headlineContent = { Text(option.title) },
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = model.isNotBlank(), onClick = {
                onSave(SavedFileModel(existing?.id ?: UUID.randomUUID().toString(), model.trim(), source))
            }) { Text("Save model") }
        },
        dismissButton = {
            Row {
                if (existing != null) TextButton(onClick = onRemove) { Text("Remove") }
                TextButton(onClick = onClose) { Text("Cancel") }
            }
        },
    )
}

private val FileModelProvider.title: String
    get() = if (this == FileModelProvider.GROQ) "Groq" else "Configured provider"

@Composable
private fun ProviderCredentials(provider: ProviderConfig, groqSaved: Boolean, openAiSaved: Boolean, onSaved: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = context.mods.settings
    var endpoint by remember(provider) { mutableStateOf(provider.endpoint) }
    var model by remember(provider) { mutableStateOf(provider.model) }
    var key by remember(provider) { mutableStateOf(provider.token) }
    var groqKey by remember { mutableStateOf("") }
    var openAiKey by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("New connections start with dictation only. Allow other features in Provider access.", style = MaterialTheme.typography.bodySmall)
        Text("Configured provider", style = MaterialTheme.typography.titleSmall)
        OutlinedTextField(endpoint, { endpoint = it }, Modifier.fillMaxWidth(), label = { Text("HTTPS endpoint") }, singleLine = true)
        OutlinedTextField(model, { model = it }, Modifier.fillMaxWidth(), label = { Text("Default file model ID") }, singleLine = true)
        OutlinedTextField(key, { key = it }, Modifier.fillMaxWidth(), label = { Text("Provider API key") }, singleLine = true,
            visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
        Button(enabled = !busy, onClick = {
            val sameEndpoint = endpoint.trim().trimEnd('/') == provider.endpoint.trimEnd('/')
            val credential = if (!sameEndpoint && key == provider.token) "" else key.trim()
            val config = ProviderConfig(endpoint.trim(), model.trim(), credential)
            busy = true
            scope.launch {
                val saved = withContext(Dispatchers.IO) {
                    runCatching {
                        Transcriber.endpoint(config.endpoint)
                        require(config.model.isNotBlank())
                        store.saveConfiguredProvider(config)
                    }.isSuccess
                }
                if (saved) onSaved()
                busy = false
                context.notice(if (saved) "Provider saved" else "Check the endpoint and model")
            }
        }) { Text("Save provider") }
        if (!provider.openAi) {
            HorizontalDivider()
            OutlinedTextField(openAiKey, { openAiKey = it }, Modifier.fillMaxWidth(), label = { Text("OpenAI API key") },
                placeholder = { if (openAiSaved) Text("Key saved") }, singleLine = true,
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            Button(enabled = openAiKey.isNotBlank() && !busy, onClick = {
                val credential = openAiKey.trim()
                busy = true
                scope.launch {
                    val saved = withContext(Dispatchers.IO) { runCatching { store.saveOpenAiKey(credential) }.isSuccess }
                    if (saved) {
                        openAiKey = ""
                        onSaved()
                    }
                    busy = false
                    context.notice(if (saved) "OpenAI key saved" else "Could not save OpenAI key")
                }
            }) { Text("Save OpenAI key") }
        }
        HorizontalDivider()
        OutlinedTextField(
            groqKey, { groqKey = it }, Modifier.fillMaxWidth(), label = { Text("Groq API key") },
            placeholder = { if (groqSaved) Text("Key saved") },
            singleLine = true, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        )
        Button(enabled = groqKey.isNotBlank() && !busy, onClick = {
            val credential = groqKey.trim()
            busy = true
            scope.launch {
                val saved = withContext(Dispatchers.IO) { runCatching { store.saveGroq(credential) }.isSuccess }
                if (saved) {
                    groqKey = ""
                    onSaved()
                }
                busy = false
                context.notice(if (saved) "Groq key saved" else "Could not save Groq key")
            }
        }) { Text("Save Groq key") }
    }
}
