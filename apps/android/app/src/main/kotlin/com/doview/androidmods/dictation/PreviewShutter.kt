package com.doview.androidmods.dictation

import kotlinx.coroutines.CompletableDeferred

/** One instance per camera preview. Only a shutter press completes the request. */
internal class PreviewShutter {
    private val request = CompletableDeferred<Boolean>()
    var flash = false
        private set

    fun toggleFlash() {
        if (!request.isCompleted) flash = !flash
    }

    fun press() = request.complete(flash)

    suspend fun awaitFlash(flashAvailable: Boolean): Boolean = request.await() && flashAvailable
}
