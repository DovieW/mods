package com.doview.androidmods.notifications

import android.content.Context
import com.doview.androidmods.settings.ProviderStore
import com.doview.androidmods.settings.ProviderUse
import com.doview.androidmods.settings.SettingsStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

// Never export these settings or include them in a portable profile.
@Serializable
internal data class SummarySetup(
    val source: String,
    val endpoint: String,
    val model: String,
    val language: String = "",
    val instructions: String = "",
    val words: Int = 65,
)

@Serializable
internal data class LocalNotices(
    val excluded: Set<String> = emptySet(),
    val noAi: Set<String> = emptySet(),
    val summary: SummarySetup? = null,
    val retentionDays: Int? = null,
    val focusUntil: Long = 0,
    val pauseUntil: Long = 0,
    val notify: Boolean = true,
    val focusMinutes: Int = 60,
    val dailyDue: Long = 0,
    val dailyMinute: Int? = null,
    val expireDue: Long = 0,
)

internal class NoticePreferences(context: Context) {
    private val file by lazy { context.getSharedPreferences("notification-manager-device", Context.MODE_PRIVATE) }
    private val json = Json { ignoreUnknownKeys = true }
    private val mutable = MutableStateFlow<LocalNotices?>(null)
    val state = mutable.asStateFlow()

    @Synchronized
    fun read(): LocalNotices = mutable.value ?: (file.getString("settings", null)?.let {
        json.decodeFromString<LocalNotices>(it)
    } ?: LocalNotices()).also { mutable.value = it }

    @Synchronized
    fun edit(transform: (LocalNotices) -> LocalNotices): LocalNotices {
        val before = read()
        val updated = transform(before)
        if (updated != before) {
            check(file.edit().putString("settings", json.encodeToString(LocalNotices.serializer(), updated)).commit())
            mutable.value = updated
        }
        return updated
    }
}

internal data class SummarySource(val label: String, val store: ProviderStore, val endpoint: String) {
    val granted get() = ProviderUse.NOTIFICATIONS in store.grants()
    fun matches(setup: SummarySetup) = setup.source == store.name && endpoint == setup.endpoint
}

internal fun SettingsStore.summarySources() = credentialSources().mapNotNull { (name, store) ->
    val endpoint = store.endpoint ?: return@mapNotNull null
    val url = endpoint.toHttpUrlOrNull() ?: return@mapNotNull null
    if (!url.isHttps || url.username.isNotBlank() || url.password.isNotBlank() ||
        url.query != null || url.fragment != null) return@mapNotNull null
    SummarySource("$name · " + url.host, store, endpoint)
}

// Group summaries, ongoing work and protected categories are filtered by the platform adapter.
// Additional conservative checks keep common security codes out of both local storage and prompts.
internal object PrivateNotice {
    private val credential = Regex(
        """(?i)\b(?:otp|totp|2fa|mfa|passcode|one[- ]time|verification|login code|security code|authenticator|verify your|sign[- ]in code|authentication code|password reset|access code|confirmation code|pin code|code de validation|código de verificación)\b|קוד (?:אימות|חד פעמי)"""
    )
    private val plainCode = Regex("""(?:G-)?\d{4,8}""")
    private val number = Regex("""(?<!\d)\d{4,8}(?!\d)""")
    fun sensitive(title: String, text: String): Boolean {
        val content = "$title $text"
        return credential.containsMatchIn(content) ||
            (number.containsMatchIn(content) && (content.contains("code", true) || content.contains("PIN"))) ||
            plainCode.matches(text.trim()) || plainCode.matches(title.trim()) ||
            text.equals("Sensitive notification content hidden", ignoreCase = true)
    }
}
