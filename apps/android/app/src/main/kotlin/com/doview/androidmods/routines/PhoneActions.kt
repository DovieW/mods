package com.doview.androidmods.routines

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.provider.AlarmClock
import android.provider.Settings
import com.doview.actions.Action
import com.doview.actions.ActionFailure
import com.doview.actions.Values
import com.doview.androidmods.bluetooth.LocalAudio
import com.doview.androidmods.mods
import com.doview.androidmods.notifications.CATCH_UP_ID
import com.doview.androidmods.notifications.CatchUpActivity
import dev.patrickgold.florisboard.mods.system.ModSystemSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

internal class PhoneActions(private val host: Activity, private val bindings: Map<String, Binding>) {
    private val app = host.mods
    private val audio = LocalAudio(host)

    private suspend fun open(intent: Intent) = withContext(Dispatchers.Main) {
        if (host.isFinishing || host.isDestroyed) throw ActionFailure("cancelled")
        host.startActivity(intent)
    }

    suspend fun invoke(spec: Action, values: Values): Values {
        val config = app.config.value ?: throw ActionFailure("disabled")
        fun local(type: String) = bindings["$type:${values.getValue(type).content}"] ?: throw ActionFailure("setup")
        fun status(key: String, value: Boolean) = mapOf(key to JsonPrimitive(value))
        fun percent(max: Int) = (values.getValue("percent").int / 100.0 * max).roundToInt()
        fun device() = local("device").value
        if (spec.owner == "notification-manager" && !config.notifications.enabled ||
            spec.owner == "brightness" && !config.brightnessEnabled ||
            spec.owner == "obsidian" && !config.obsidianEnabled) throw ActionFailure("disabled")
        try {
            when (spec.id) {
                "bluetooth.ensure-enabled" -> audio.exclusive { ensureEnabled() }
                "bluetooth.inspect" -> return status("connected", audio.exclusive { connected(device()) })
                "bluetooth.connect-audio" -> {
                    if (!audio.exclusive { connect(device()) }) {
                        open(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
                        throw ActionFailure("check-bluetooth")
                    }
                    return status("connected", true)
                }
                "bluetooth.disconnect-audio" -> audio.exclusive { disconnect(device()) }
                "bluetooth.open-device-settings" -> open(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
                "audio.check-media-output" -> return status("selected", audio.exclusive { selected(device()) })
                "audio.select-media-output" -> audio.exclusive { select(device()) }
                "audio.open-output-picker" -> audio.picker()
                "audio.set-volume" -> {
                    val manager = app.getSystemService(AudioManager::class.java)
                    if (manager.isVolumeFixed) throw ActionFailure("fixed-volume")
                    val stream = AudioManager.STREAM_MUSIC
                    manager.setStreamVolume(stream, percent(manager.getStreamMaxVolume(stream)), 0)
                }
                "notifications.start-focus", "notifications.end-focus" ->
                    if (!app.notices.setFocus(values["minutes"]?.int)) throw ActionFailure("notification-access")
                "notifications.open-catch-up" -> {
                    val id = app.notices.catchUpForRoutine()
                    if (id != null) open(Intent(host, CatchUpActivity::class.java).putExtra(CATCH_UP_ID, id))
                    else open(routinesIntent(host).putExtra("screen", "notification-manager"))
                }
                "system.open-app" -> open(app.packageManager.getLaunchIntentForPackage(local("app").value)
                    ?: throw ActionFailure("app-missing"))
                "system.open-settings" -> open(Intent(Settings.ACTION_SETTINGS))
                "system.start-timer" -> open(Intent(AlarmClock.ACTION_SET_TIMER)
                    .putExtra(AlarmClock.EXTRA_LENGTH, values.getValue("seconds").int)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, true))
                "brightness.set" -> if (!Settings.System.canWrite(host) || !Settings.System.putInt(
                    host.contentResolver, Settings.System.SCREEN_BRIGHTNESS, percent(255).coerceAtLeast(1)))
                    throw ActionFailure("write-settings")
                "brightness.adaptive" -> if (!ModSystemSettings.writeSwitch(host, Settings.System.SCREEN_BRIGHTNESS_MODE,
                    values.getValue("enabled").boolean)) throw ActionFailure("write-settings")
                "obsidian.sync-vault" -> if (!app.nativeVaults.syncForRoutine(local("vault").value))
                    throw ActionFailure("vault-busy")
                "obsidian.open-vault", "obsidian.open-note" -> {
                    val binding = local(if ("note" in values) "note" else "vault")
                    val vault = app.nativeVaults.vaults.value.singleOrNull { it.id == binding.value }
                        ?: throw ActionFailure("setup")
                    val uri = Uri.Builder().scheme("obsidian").authority("open")
                        .appendQueryParameter("vault", vault.name)
                    if ("note" in values) uri.appendQueryParameter("file", binding.path)
                    open(Intent(Intent.ACTION_VIEW, uri.build()).setPackage("md.obsidian"))
                }
                else -> throw ActionFailure("not-allowed")
            }
        } catch (_: ActivityNotFoundException) {
            throw ActionFailure("app-missing")
        } catch (_: SecurityException) {
            throw ActionFailure("permission")
        }
        return emptyMap()
    }
}

internal fun explain(code: String) = when (code) {
    "ok" -> "Done"
    "cancelled" -> "Cancelled"
    "disabled" -> "Enable this routine and its mods in Settings."
    "check-profile", "check-bluetooth", "bluetooth-off" -> "Check the connection in Bluetooth settings."
    "radio-paused", "handoff-busy" -> "Bluetooth handoff is in progress. Try again when it finishes."
    "choose-output" -> "Choose your headphones as the media output."
    "pair-again" -> "Pair the headphones and select them again in Routines."
    "setup", "app-missing" -> "Setup needed. Check the routine and its saved devices or apps."
    "notification-access" -> "Allow notification access and enable Notification Manager."
    "nearby-devices" -> "Allow Nearby devices in Routines."
    "write-settings" -> "Allow Android Mods to change system settings."
    "timeout" -> "The action took too long. Check the result before trying again."
    "locked" -> "Unlock the phone to run this routine."
    "not-allowed", "permission" -> "Check permissions in Routines."
    "busy" -> "Another routine is running."
    "partial" -> "Some steps failed. Check recent runs."
    "vault-busy" -> "Check sync status in Obsidian settings."
    else -> "Could not complete the action. Check recent runs in Routines."
}
