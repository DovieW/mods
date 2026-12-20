package com.doview.androidmods.remotesend

import android.content.Context
import com.doview.androidmods.core.remotesend.PreferenceEnvelope
import com.doview.androidmods.core.remotesend.openRoutines
import com.doview.androidmods.mods
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException

internal suspend fun Context.routineSources() = withContext(Dispatchers.IO) {
    if (mods.config.value?.remoteSendEnabled != true) return@withContext emptyList()
    RemoteStore(applicationContext).devices().filter { "preferences" in it.approved }.map { it.pairId to it.name }
}

internal suspend fun Context.routinePublication(id: String) = withContext(Dispatchers.IO) {
    val store = RemoteStore(applicationContext)
    fun current() = store.devices().singleOrNull { it.pairId == id && "preferences" in it.approved &&
        mods.config.value?.let { config -> config.remoteSendEnabled && config.routinesEnabled } == true }
    val device = requireNotNull(current())
    for (route in device.ordered()) {
        try {
            val data = RemoteApi(route).json<PreferenceEnvelope>("/v1/routines")
            require(device == current())
            return@withContext data.openRoutines(device.key, id, System.currentTimeMillis() / 1000)
        } catch (_: RouteOffline) {
            continue
        } catch (e: RemoteDenied) {
            if (e.status != 404) throw e
        }
    }
    throw IOException("Check device sharing and retry delivery")
}
