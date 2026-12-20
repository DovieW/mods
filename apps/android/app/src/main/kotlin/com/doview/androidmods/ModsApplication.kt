package com.doview.androidmods

import android.app.Application
import com.doview.androidmods.obsidian.updateSchedule
import com.doview.androidmods.platform.removeEmptyTaskCards
import com.doview.androidmods.quickactions.ImageToolsActivity
import com.doview.androidmods.remotesend.RemoteSendActivity
import android.content.Context
import com.doview.androidmods.dictation.ImageFolders
import com.doview.androidmods.device.FlashlightRuntime
import com.doview.androidmods.device.HeadphoneRuntime
import dev.patrickgold.florisboard.mods.recovery.RecoveryHistory
import kotlinx.coroutines.sync.Mutex
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.history.DictationHistory
import com.doview.androidmods.obsidian.VaultWorkspace
import com.doview.androidmods.settings.SettingsStore
import dev.patrickgold.florisboard.mods.recovery.RecoveryReminders
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class ModsApplication : Application() {
    val appScope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    internal val profilePrivacy by lazy {
        com.doview.androidmods.platform.ProfilePrivacy(getSystemService(android.os.UserManager::class.java))
    }
    internal val tailTimers by lazy { com.doview.androidmods.tailscale.TailRuntime(this) }
    val settingsUnavailable = MutableStateFlow(false)
    val settings by lazy { SettingsStore(this) }
    internal val clipboardHistory by lazy { com.doview.androidmods.quickactions.ClipboardHistory(this) }
    val history by lazy { DictationHistory(this) }
    internal val recoveryHistory by lazy { RecoveryHistory(this) }
    internal val flashlight by lazy { FlashlightRuntime(this) }
    internal val headphones by lazy { HeadphoneRuntime(this) }
    internal val notices by lazy { com.doview.androidmods.notifications.NotificationRuntime(this) }
    internal val routines by lazy { com.doview.androidmods.routines.PhoneRoutines(this) }
    internal val smartDnd by lazy { com.doview.androidmods.device.SmartDnd(this) }

    internal fun flashlightDeadline(id: String) {
        if (config.value?.flashlightEnabled == true) flashlight.deadline(id)
    }

    private val folderGrants = Mutex()
    internal val nativeVaults by lazy { com.doview.androidmods.obsidian.NativeVaults(this) }
    internal val obsidian: VaultWorkspace by lazy {
        VaultWorkspace(this, folderGrants) { tree -> imageFolders.sources.value.any { it.tree == tree } }
            .also { it.onFiled = { tree -> nativeVaults.trigger("Capture", tree) } }
    }
    internal val imageFolders: ImageFolders by lazy {
        ImageFolders(this, folderGrants) { tree -> obsidian.configured.value.any { it.tree == tree } }
    }
    val config by lazy {
        settings.config.data.map<ModsConfig, ModsConfig?> { it }
            .catch { failure ->
                if (failure is kotlinx.coroutines.CancellationException) throw failure
                settingsUnavailable.value = true
                emit(null)
            }.stateIn(appScope, SharingStarted.Eagerly, null)
    }

    override fun onCreate() {
        super.onCreate()
        appScope.launch(Dispatchers.IO) {
            config.filterNotNull().map { it.notifications }.distinctUntilChanged().collect { notices.configure(it) }
        }
        appScope.launch {
            config.filterNotNull().map { it.tailscale }.distinctUntilChanged().collect { tailTimers.refresh() }
        }
        appScope.launch(Dispatchers.IO) {
            config.filterNotNull().map { it.linkRouting.enabled }.distinctUntilChanged().collect {
                com.doview.androidmods.links.syncLinkHandler(this@ModsApplication, it)
            }
        }
        appScope.launch {
            config.filterNotNull().map { it.remoteSendEnabled }.distinctUntilChanged().collect { enabled ->
                if (!enabled) com.doview.androidmods.remotesend.RemoteTransfers.stop()
            }
        }
        appScope.launch(Dispatchers.IO) {
            config.filterNotNull().map { it.routinesEnabled && it.nfcActionsEnabled }.distinctUntilChanged()
                .collect { com.doview.androidmods.routines.syncTagDispatch(this@ModsApplication, it) }
        }
        appScope.launch { removeEmptyTaskCards(ImageToolsActivity::class.java, RemoteSendActivity::class.java) }
        appScope.launch {
            config.filterNotNull().map { it.clipboardRetention }.distinctUntilChanged().collect { retention ->
                try { clipboardHistory.sweep(retention) }
                catch (failure: kotlinx.coroutines.CancellationException) { throw failure }
                catch (_: Exception) { android.util.Log.w("ClipboardHistory", "Could not apply retention") }
            }
        }
        appScope.launch(Dispatchers.IO) {
            config.filterNotNull().map { it.obsidianEnabled }.distinctUntilChanged().collect { enabled ->
                runCatching { nativeVaults.updateSchedule(enabled) }
                    .onFailure { nativeVaults.notice.value = "Check Android background sync settings." }
            }
        }
        appScope.launch {
            config.filterNotNull().map { it.smartDndEnabled }.distinctUntilChanged().collect(smartDnd::update)
        }
        appScope.launch {
            var active = false
            config.filterNotNull().map { it.flashlightEnabled to it.flashlightSeconds }.distinctUntilChanged()
                .collect { (enabled, seconds) ->
                    if (enabled) flashlight.update(seconds)
                    else if (active) flashlight.close()
                    active = enabled
                }
        }
        appScope.launch {
            var active = getSharedPreferences("speaker-guard-mute", MODE_PRIVATE).getBoolean("owned", false)
            config.filterNotNull().map { it.headphonesEnabled }.distinctUntilChanged().collect { enabled ->
                if (enabled) headphones.start()
                else if (active) headphones.close()
                active = enabled
            }
        }
        appScope.launch {
            config.filterNotNull()
                .map { Triple(it.recoveryEnabled, it.recoveryAutoStartShizuku, it.recoveryAutoStartTermux) }
                .distinctUntilChanged()
                .collect { (enabled, shizuku, termux) ->
                    RecoveryReminders.syncSchedule(this@ModsApplication, enabled, shizuku || termux)
                }
        }
    }
}

val Context.mods: ModsApplication get() = applicationContext as ModsApplication
