package com.doview.androidmods.settings

import android.content.Context
import android.graphics.PointF
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataMigration
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import com.doview.androidmods.actions.ActionResolverConnection
import com.doview.androidmods.core.LegacySettings
import com.doview.androidmods.core.ActionResolverProvider
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.FileModelProvider
import com.doview.androidmods.core.ModsConfig
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.math.abs
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

data class ProviderConfig(val endpoint: String, val model: String, val token: String) {
    val openAi get() = endpoint.toHttpUrlOrNull()?.let { it.isHttps && it.host == "api.openai.com" } == true
    val ready get() = endpoint.isNotBlank() && model.isNotBlank() && when (endpoint.toHttpUrlOrNull()?.host) {
        "api.openai.com", "api.groq.com" -> token.isNotBlank()
        else -> true
    }

    companion object {
        const val OPENAI_ENDPOINT = "https://api.openai.com/v1"
        const val GPT_TRANSCRIBE = "gpt-transcribe"
        const val GROQ_ENDPOINT = "https://api.groq.com/openai/v1"
        const val GROQ_TURBO = "whisper-large-v3-turbo"
    }
}

internal enum class ProviderUse(val label: String) {
    DICTATION("Dictation and cleanup"),
    ACTIONS("Instant Actions"),
    OCR("Image text recognition"),
    VOICE_NOTES("Voice note transcription"),
    NOTIFICATIONS("Notification summaries");

    companion object {
        // Legacy credentials predate this use. Never expand their grants on upgrade.
        val legacy = setOf(DICTATION, ACTIONS, OCR, VOICE_NOTES)
    }
}

class SettingsStore(context: Context) {
    private val legacy = File(context.filesDir.parentFile, "jetpref_datastore/florisboard-app-prefs.jetpref")
    val provider = ProviderStore(context)
    private val groq by lazy { ProviderStore(context, "mods-groq") }
    private val openAi by lazy { ProviderStore(context, "mods-openai") }
    val todoist by lazy { ProviderStore(context, "instant-actions-todoist") }
    private val actionResolver by lazy { ProviderStore(context, "instant-actions-resolver") }
    val groqConfigured get() = groq.configured
    internal val legacyActionResolverConfigured get() = actionResolver.configured

    internal fun credentialSources(): List<Pair<String, ProviderStore>> = buildList {
        if (provider.configured) add("Configured provider" to provider)
        if (openAi.configured && provider.configured && provider.endpoint?.toHttpUrlOrNull()?.host != "api.openai.com") add("OpenAI" to openAi)
        if (groq.configured) add("Groq" to groq)
        if (actionResolver.configured) add("Previous custom connection" to actionResolver)
    }

    internal fun hasOpenAiKey(configured: ProviderConfig): Boolean =
        if (configured.openAi) configured.token.isNotBlank() else openAi.read().token.isNotBlank()

    internal fun readOpenAi(use: ProviderUse): ProviderConfig {
        val configured = provider.read()
        return if (configured.openAi) provider.authorized(use, configured)
            else openAi.authorized(use).copy(endpoint = ProviderConfig.OPENAI_ENDPOINT)
    }

    fun saveConfiguredProvider(config: ProviderConfig) {
        if (!config.openAi) {
            runCatching { provider.read() }.getOrNull()?.takeIf { it.openAi && it.token.isNotBlank() }
                ?.let { saveOpenAiKey(it.token, provider.grants()) }
        }
        provider.save(config)
    }

    internal fun saveOpenAiKey(token: String, preserve: Set<ProviderUse>? = null) {
        openAi.save(ProviderConfig(ProviderConfig.OPENAI_ENDPOINT, ProviderConfig.GPT_TRANSCRIBE, token.trim()), preserve)
    }

    internal fun readActionResolver(
        settings: ActionResolverSettings, use: ProviderUse = ProviderUse.ACTIONS,
    ): ActionResolverConnection? {
        val source = when (settings.provider) {
            ActionResolverProvider.OPENAI -> readOpenAi(use).takeIf { it.token.isNotBlank() }
                ?.copy(endpoint = ProviderConfig.OPENAI_ENDPOINT)
            ActionResolverProvider.GROQ -> readGroq(use).takeIf { it.token.isNotBlank() }
            ActionResolverProvider.CONFIGURED -> provider.authorized(use).takeUnless { it.openAi }
                ?.takeIf { validResolverEndpoint(it.endpoint) && it.ready }
            ActionResolverProvider.CUSTOM -> if (!actionResolver.configured) null else actionResolver.authorized(use)
                .takeIf { validResolverEndpoint(it.endpoint) }
        } ?: return null
        val chatCompletions = settings.provider in setOf(ActionResolverProvider.GROQ, ActionResolverProvider.CONFIGURED)
        return ActionResolverConnection(source.copy(model = settings.model),
            if (chatCompletions) ActionResolverTier.PROJECT else settings.tier, chatCompletions)
    }

    internal fun readFileProvider(settings: DictationSettings, use: ProviderUse = ProviderUse.DICTATION): ProviderConfig =
        readFileModel(settings, settings.fileModelId, use) ?: provider.authorized(use)

    internal fun readFileModel(settings: DictationSettings, modelId: String, use: ProviderUse): ProviderConfig? = when (modelId) {
        DictationSettings.CONFIGURED_FILE_MODEL -> provider.authorized(use)
        DictationSettings.GROQ_FILE_MODEL -> readGroq(use)
        DictationSettings.GPT_FILE_MODEL -> readOpenAi(use).copy(model = ProviderConfig.GPT_TRANSCRIBE)
        else -> settings.savedFileModels.firstOrNull { it.id == modelId }?.let { choice ->
            val source = if (choice.provider == FileModelProvider.GROQ) readGroq(use) else provider.authorized(use)
            source.copy(model = choice.model)
        }
    }

    private fun readGroq(use: ProviderUse): ProviderConfig {
        val saved = groq.authorized(use)
        val token = saved.token.takeIf { saved.endpoint == ProviderConfig.GROQ_ENDPOINT }.orEmpty()
        return ProviderConfig(ProviderConfig.GROQ_ENDPOINT, ProviderConfig.GROQ_TURBO, token)
    }

    fun saveGroq(token: String) {
        require(token.isNotBlank())
        groq.save(ProviderConfig(ProviderConfig.GROQ_ENDPOINT, ProviderConfig.GROQ_TURBO, token.trim()))
    }
    private val controls = context.getSharedPreferences("dictation-controls", Context.MODE_PRIVATE)
    internal fun popupPosition() = controlPosition("popup")
    internal fun quickDockPosition() = controlPosition("quickDock")

    internal fun savePopupPosition(x: Float, y: Float) = saveControlPosition("popup", x, y)
    internal fun saveQuickDockPosition(x: Float, y: Float) = saveControlPosition("quickDock", x, y)

    private fun controlPosition(key: String): PointF? {
        val x = controls.getFloat("${key}X", -1f)
        val y = controls.getFloat("${key}Y", -1f)
        return if (x in 0f..1f && y in 0f..1f) PointF(x, y) else null
    }

    private fun saveControlPosition(key: String, x: Float, y: Float) {
        controls.edit().putFloat("${key}X", x).putFloat("${key}Y", y).apply()
    }

    internal fun autoSendOverride(packageName: String): Boolean? {
        val deadline = controls.getLong("sendOverride:$packageName", 0)
        return (deadline > 0).takeIf { abs(deadline) > System.currentTimeMillis() }
    }

    internal fun rememberAutoSendOverride(packageName: String, enabled: Boolean?, seconds: Int) {
        val key = "sendOverride:$packageName"
        if (enabled == null || seconds == 0) {
            if (controls.contains(key)) controls.edit().remove(key).apply()
        } else {
            val deadline = System.currentTimeMillis() + seconds * 1_000L
            controls.edit().putLong(key, if (enabled) deadline else -deadline).apply()
        }
    }
    private val prefsFile = File(context.filesDir, "mods-config.json")
    val config = DataStoreFactory.create(
        serializer = object : Serializer<ModsConfig> {
            override val defaultValue = ModsConfig()
            override suspend fun readFrom(input: InputStream): ModsConfig =
                try {
                    ModsConfig.decode(input.reader().readText())
                } catch (failure: IllegalArgumentException) {
                    throw CorruptionException("Android Mods settings could not be read", failure)
                }
            override suspend fun writeTo(t: ModsConfig, output: OutputStream) {
                output.write(ModsConfig.json.encodeToString(t.checked()).encodeToByteArray())
            }
        },
        migrations = listOf(object : DataMigration<ModsConfig> {
            override suspend fun shouldMigrate(currentData: ModsConfig): Boolean = !prefsFile.exists() && legacy.isFile

            override suspend fun migrate(currentData: ModsConfig): ModsConfig {
                val values = legacy.useLines { LegacySettings.read(it) }
                LegacySettings.provider(values)?.let { old ->
                    if (old.endpoint.isNotBlank() && !provider.configured) {
                        provider.save(ProviderConfig(old.endpoint, old.model, old.token), ProviderUse.legacy)
                    }
                }
                return LegacySettings.config(values)
            }

            override suspend fun cleanUp() = Unit
        }),
        produceFile = { prefsFile },
    )

    suspend fun edit(change: (ModsConfig) -> ModsConfig) = config.updateData { change(it).checked() }
}

internal fun validResolverEndpoint(endpoint: String): Boolean = endpoint.toHttpUrlOrNull()?.let {
    it.isHttps && it.username.isEmpty() && it.password.isEmpty() && it.query == null && it.fragment == null
} == true

/** Authenticated encrypted credential storage, separate from portable configuration. */
class ProviderStore(context: Context, internal val name: String = "mods-provider") {
    private val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
    private val alias = if (name == "mods-provider") "android-mods-provider-v1" else "android-mods-$name-v1"

    val configured get() = prefs.contains("endpoint")
    internal val endpoint get() = prefs.getString("endpoint", null)
    private val revision = kotlinx.coroutines.flow.MutableStateFlow(0L)
    internal val changes: kotlinx.coroutines.flow.StateFlow<Long> get() = revision

    @Synchronized
    fun read(): ProviderConfig {
        val endpoint = prefs.getString("endpoint", "https://api.openai.com/v1").orEmpty()
        val model = prefs.getString("model", "gpt-4o-mini-transcribe").orEmpty()
        val encrypted = prefs.getString("credential", null)
        val token = if (encrypted == null) "" else {
            val payload = Base64.decode(encrypted, Base64.NO_WRAP)
            require(payload.size >= 28)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, payload.copyOfRange(0, 12)))
            cipher.updateAAD(endpoint.encodeToByteArray())
            cipher.doFinal(payload, 12, payload.size - 12).decodeToString()
        }
        return ProviderConfig(endpoint, model, token)
    }

    // A missing grants field on an existing credential denotes its original Android usage.
    // A newly configured endpoint begins with dictation alone. Grants never enter ModsConfig.
    @Synchronized
    internal fun grants(): Set<ProviderUse> {
        if (!configured) return emptySet()
        val saved = prefs.getStringSet("uses-v1", null) ?: return ProviderUse.legacy
        return ProviderUse.entries.filterTo(mutableSetOf()) { it.name in saved }
    }

    @Synchronized
    internal fun allow(use: ProviderUse, enabled: Boolean) {
        check(configured)
        val grants = if (enabled) grants() + use else grants() - use
        check(prefs.edit().putStringSet("uses-v1", grants.map { it.name }.toSet()).commit())
        revision.value++
    }

    @Synchronized
    internal fun authorized(use: ProviderUse, connection: ProviderConfig = read()): ProviderConfig =
        if (use in grants() && connection.endpoint == prefs.getString("endpoint", null)) connection
        else ProviderConfig("", "", "")

    fun save(value: ProviderConfig) = save(value, null)

    @Synchronized
    internal fun save(value: ProviderConfig, preserve: Set<ProviderUse>?) {
        val previous = prefs.getString("endpoint", null)
        val allowed = preserve ?: if (previous == value.endpoint) grants() else setOf(ProviderUse.DICTATION)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(value.endpoint.encodeToByteArray())
        val encrypted = cipher.iv + cipher.doFinal(value.token.encodeToByteArray())
        check(prefs.edit().putString("endpoint", value.endpoint).putString("model", value.model)
            .putString("credential", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .putStringSet("uses-v1", allowed.map { it.name }.toSet()).commit())
        revision.value++
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return store.getKey(alias, null) as? SecretKey ?: KeyGenerator
            .getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
                init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build())
            }.generateKey()
    }
}
