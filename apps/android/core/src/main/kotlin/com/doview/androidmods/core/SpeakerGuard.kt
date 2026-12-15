package com.doview.androidmods.core

enum class MediaOutput { HEADPHONES, SPEAKER, OTHER, UNKNOWN }

class SpeakerGuard(initiallyBlocked: Boolean = false) {
    private var lastKnown = MediaOutput.UNKNOWN
    private var blocked = initiallyBlocked
    private var overrideUntil = 0L

    fun useSpeakerUntil(deadline: Long) { overrideUntil = deadline }

    fun releaseCurrentFallback() { blocked = false }

    fun update(output: MediaOutput, now: Long): Boolean? {
        if (output == MediaOutput.UNKNOWN) return null
        if (output == MediaOutput.SPEAKER && lastKnown == MediaOutput.HEADPHONES) blocked = true
        if (output != MediaOutput.SPEAKER) blocked = false
        lastKnown = output
        return blocked && now >= overrideUntil
    }
}
