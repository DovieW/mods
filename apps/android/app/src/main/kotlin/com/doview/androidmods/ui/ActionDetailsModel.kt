package com.doview.androidmods.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.ActionResolverProvider
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.settings.ProviderConfig

internal val ActionResolverProvider.title: String
    get() = when (this) {
        ActionResolverProvider.OPENAI -> "OpenAI"
        ActionResolverProvider.GROQ -> "Groq"
        ActionResolverProvider.CONFIGURED -> "Configured provider"
        ActionResolverProvider.CUSTOM -> "Previous custom connection"
    }

@Composable
internal fun ActionDetailsModel(
    settings: ActionResolverSettings,
    configured: ProviderConfig,
    groqSaved: Boolean,
    openAiSaved: Boolean,
    legacySaved: Boolean,
    save: (ActionResolverSettings) -> Unit,
) {
    var provider by rememberSaveable(settings.provider) { mutableStateOf(settings.provider) }
    var model by rememberSaveable(settings.model) { mutableStateOf(settings.model) }
    var tier by rememberSaveable(settings.tier) { mutableStateOf(settings.tier) }
    val options = buildList {
        add(ActionResolverProvider.OPENAI)
        add(ActionResolverProvider.GROQ)
        if (!configured.openAi || settings.provider == ActionResolverProvider.CONFIGURED) add(ActionResolverProvider.CONFIGURED)
        if (legacySaved || settings.provider == ActionResolverProvider.CUSTOM) add(ActionResolverProvider.CUSTOM)
    }
    val missingConnection = when (provider) {
        ActionResolverProvider.OPENAI -> !openAiSaved
        ActionResolverProvider.GROQ -> !groqSaved
        ActionResolverProvider.CONFIGURED -> configured.openAi || !configured.ready
        ActionResolverProvider.CUSTOM -> !legacySaved
    }
    val supportsTier = provider == ActionResolverProvider.OPENAI || provider == ActionResolverProvider.CUSTOM
    val selection = ActionResolverSettings(provider, model.trim(), if (supportsTier) tier else ActionResolverTier.PROJECT)
    Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Action details model", style = MaterialTheme.typography.titleMedium)
        Text("Fills in action details and asks follow-up questions after routing.",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        ActionEvalMenu(provider.title, options.associate { it.name to it.title }) { name ->
            val selected = ActionResolverProvider.valueOf(name)
            if (provider != selected) {
                provider = selected
                if (provider == settings.provider) {
                    model = settings.model
                    tier = settings.tier
                } else {
                    model = when (provider) {
                        ActionResolverProvider.OPENAI -> ActionResolverSettings.DEFAULT_MODEL
                        ActionResolverProvider.GROQ -> ActionResolverSettings.GROQ_DEFAULT_MODEL
                        else -> ""
                    }
                    tier = if (provider == ActionResolverProvider.OPENAI) ActionResolverTier.FAST else ActionResolverTier.PROJECT
                }
            }
        }
        if (missingConnection) {
            Text("Set up ${provider.title} under Provider credentials.", style = MaterialTheme.typography.bodySmall)
        } else if (!openAiSaved) {
            Text("Instant Actions also needs an OpenAI key for the routing decisions.", style = MaterialTheme.typography.bodySmall)
        }
        OutlinedTextField(model, { model = it.take(150) }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Text model ID") })
        if (supportsTier) {
            ActionEvalMenu(tier.label, ActionResolverTier.entries.associate { it.id to it.label }) { id ->
                tier = ActionResolverTier.entries.first { it.id == id }
            }
        }
        Button(onClick = { save(selection) }, enabled = !missingConnection && selection != settings &&
            selection.model.isNotBlank() && selection.model.none(Char::isISOControl)) { Text("Save action model") }
    }
}
