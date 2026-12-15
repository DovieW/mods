package com.doview.androidmods.core

/** Recognizes playback controls for messaging apps that may play audio outside a media session. */
object InAppPlayback {
    const val GOOGLE_MESSAGES = "com.google.android.apps.messaging"
    private val whatsApp = setOf("com.whatsapp", "com.whatsapp.w4b")
    private val messagingApps = whatsApp + setOf(
        GOOGLE_MESSAGES, "com.microsoft.teams",
        "org.telegram.messenger", "org.telegram.messenger.web",
    )
    private val pauseLabels = setOf(
        "pause", "pause audio", "pause audio attachment", "pause audio message", "pause audio playback",
        "pause media", "pause message", "pause playback", "pause video",
        "pause voice message", "pause voice note", "pause voice recording",
    )

    fun checksControls(packageName: String) = packageName in messagingApps

    // WhatsApp chat videos can hide every control without publishing a media session.
    fun acceptsMediaWithoutControls(packageName: String) = packageName in whatsApp

    fun isPauseControl(description: CharSequence?, text: CharSequence?, isButton: Boolean): Boolean =
        description.isPauseLabel() || (isButton && text.isPauseLabel())

    fun isAttachedVoiceNotePlaying(packageName: String, description: CharSequence?): Boolean =
        packageName == GOOGLE_MESSAGES &&
            description?.splitToSequence(',')?.any { it.trim().equals("Pause audio attachment", true) } == true

    private fun CharSequence?.isPauseLabel() = this?.trim()?.toString()?.lowercase() in pauseLabels
}
