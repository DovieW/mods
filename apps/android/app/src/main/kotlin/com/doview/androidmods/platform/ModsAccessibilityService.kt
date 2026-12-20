package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.KeyguardManager
import android.content.Intent
import android.content.res.Configuration
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.EventIndex
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.core.VolumeAction
import com.doview.androidmods.core.VolumeDownGesture
import com.doview.androidmods.dictation.DictationSession
import com.doview.androidmods.dictation.RemoteDictationControls
import com.doview.androidmods.mods
import com.doview.androidmods.screentime.ScreenTimeRuntime
import com.doview.androidmods.phonecontrol.PhoneControlRuntime
import com.doview.androidmods.quickactions.QuickActions
import com.doview.androidmods.remotesend.RemoteSendActivity
import dev.patrickgold.florisboard.dictate.overlay.ForegroundMediaAccess
import dev.patrickgold.florisboard.dictate.overlay.DictationShortcutActivity
import dev.patrickgold.florisboard.mods.rotation.AppRotationRuntime
import dev.patrickgold.florisboard.mods.recovery.ShizukuRecovery
import dev.patrickgold.florisboard.mods.recovery.ShizukuWakeActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

open class ModsAccessibilityService : AccessibilityService() {
    private val scope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    private var config: ModsConfig? = null
    private val composer by lazy { Composer(this) }
    private val dictation: DictationSession by lazy {
        DictationSession(this, composer, scope) {
            updatePlatform()
            watchSession()
        }
    }
    private val quickActions by lazy { QuickActions(this, composer, scope, ::watchSession) }
    private val recoveryGuard = RecoveryGuard(this)
    private val rotation by lazy { AppRotationRuntime(this) }
    private var phoneControl: PhoneControlRuntime? = null
    private var screenTime: ScreenTimeRuntime? = null
    private var hasSyncVaults = false
    private var rotationSubscribed = false
    private var events = EventIndex<Int, () -> Unit>(emptyList())
    private val gesture = VolumeDownGesture()
    private val cancelPresses = mutableMapOf<Int, Long>()
    private val remotePresses = mutableMapOf<Int, Long>()
    private var panelUntil = 0L
    private var pendingHardwareUntil = 0L
    private var pendingHardwareResult: ((Int?) -> Unit)? = null

    private val privacy get() = mods.profilePrivacy
    private var privacyWatch: kotlinx.coroutines.Job? = null

    // Some devices don't send profile broadcasts to non-launchers. Check only profile
    // state while a session is live, never the window tree, even if focus hasn't moved.
    private fun watchSession() {
        if (paused || privacyWatch?.isActive == true) return
        privacyWatch = scope.launch {
            while (dictation.runId != null || quickActions.isOpen || phoneControl?.hasSession == true) {
                delay(150)
                if (!checkPrivacy()) break
            }
        }
    }
    @Volatile private var paused = false
    private var observingProfiles = false
    private val profileChanges = object : android.content.BroadcastReceiver() {
        override fun onReceive(context: android.content.Context, intent: Intent) {
            if (checkPrivacy()) reconcileForeground()
        }
    }

    internal fun screenAllowedNow() = active === this && !paused && privacy.allowed()

    private fun checkPrivacy(): Boolean {
        val block = !privacy.allowed()
        if (paused == block) return !block
        paused = block
        if (block) {
            pendingHome = null
            pendingHardwareResult = null
            pendingHardwareUntil = 0
            gesture.clear()
            cancelPresses.clear()
            remotePresses.clear()
            panelUntil = 0
            if (dictation.runId != null) dictation.discardForPrivacy()
            quickActions.close()
            phoneControl?.close()
            phoneControl = null
            if (rotationSubscribed) rotation.selectApp(false)
        }
        updatePlatform()
        return !block
    }

    override fun onServiceConnected() {
        active = this
        if (!observingProfiles) {
            val filter = android.content.IntentFilter(Intent.ACTION_USER_PRESENT).apply {
                addAction(Intent.ACTION_MANAGED_PROFILE_AVAILABLE)
                addAction(Intent.ACTION_MANAGED_PROFILE_UNAVAILABLE)
                if (Build.VERSION.SDK_INT >= 35) {
                    addAction(Intent.ACTION_PROFILE_AVAILABLE)
                    addAction(Intent.ACTION_PROFILE_UNAVAILABLE)
                }
            }
            androidx.core.content.ContextCompat.registerReceiver(this, profileChanges, filter,
                androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
            observingProfiles = true
        }
        checkPrivacy()
        updatePlatform()
        scope.launch {
            mods.nativeVaults.vaults.collect { vaults ->
                val available = vaults.isNotEmpty()
                if (available != hasSyncVaults) {
                    hasSyncVaults = available
                    if (!available && config?.obsidianEnabled == true) quickActions.close()
                    updatePlatform()
                }
            }
        }
        scope.launch {
            mods.config.collect { settings ->
                val wasEnabled = config?.dictation?.enabled == true
                val wasDockEnabled = dockEnabled(config)
                val wasRemoteSend = config?.remoteSendEnabled == true
                config = settings
                if (wasDockEnabled && !dockEnabled(settings)) quickActions.close()
                if (wasRemoteSend && settings?.remoteSendEnabled != true) {
                    com.doview.androidmods.remotesend.RemoteTransfers.stop()
                    if (dictation.followingHome) dictation.cancel(animated = false)
                }
                if (settings?.phoneControlEnabled != true) {
                    phoneControl?.close()
                    phoneControl = null
                }
                if (wasEnabled && settings?.dictation?.enabled != true) dictation.cancel(animated = false)
                updatePlatform()
                if (checkPrivacy()) reconcileForeground()
            }
        }
    }

    private fun updatePlatform() {
        val state = config?.takeUnless { paused }
        recoveryGuard.observe(state?.recoveryEnabled == true && state.recoveryAutoStartShizuku)
        val rotate = state?.rotationEnabled == true
        val limits = state?.takeIf { it.screenTimeEnabled }?.screenTimeMinutes.orEmpty()
        val limitsChanged = screenTime?.limits.orEmpty() != limits
        if (limitsChanged) {
            screenTime?.close()
            screenTime = if (limits.isEmpty()) null else ScreenTimeRuntime(this, limits) {
                composer.destination()?.packageName
            }
        }
        if (rotationSubscribed != rotate || limitsChanged) {
            if (rotationSubscribed && !rotate) rotation.selectApp(false)
            rotationSubscribed = rotate
            events = EventIndex(if (rotate || screenTime != null) {
                FOREGROUND_EVENTS.map { it to ::reconcileForeground }
            } else emptyList())
        }
        val info = serviceInfo ?: return
        val wantsDictation = state?.dictation?.enabled == true
        val wantsClipboard = state?.clipboardEnabled == true
        val wantsDock = dockEnabled(state)
        val keys = wantsDock || wantsDictation && (state.dictation.volumeEnabled || dictation.recording)
        val wantsEditor = wantsDictation || wantsClipboard
        val windowAccess = wantsEditor || wantsDock || rotate || screenTime != null ||
            (state?.recoveryEnabled == true && state.recoveryAutoStartShizuku)
        val flags = AccessibilityServiceInfo.DEFAULT or
            (if (windowAccess) AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
                AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS else 0) or
            (if (wantsEditor && Build.VERSION.SDK_INT >= 33) AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR else 0) or
            (if (keys || cancelPresses.isNotEmpty() || remotePresses.isNotEmpty() || gesture.hasConsumedPresses())
                AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS else 0)
        // Monitor transitions even with rotation disabled so an active recording can be discarded.
        val monitor = config?.let { it.dictation.enabled || dockEnabled(it) || it.phoneControlEnabled ||
            it.rotationEnabled || (it.screenTimeEnabled && it.screenTimeMinutes.isNotEmpty()) ||
            (it.recoveryEnabled && it.recoveryAutoStartShizuku) } == true
        val mask = (if (monitor) FOREGROUND_EVENTS else events.eventTypes).fold(0) { acc, item -> acc or item }
        if (info.flags != flags || info.eventTypes != mask) {
            info.flags = flags
            info.eventTypes = mask
            serviceInfo = info
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) privacy.onWindowPackage(event.packageName)
        if (!checkPrivacy()) return
        if (Build.VERSION.SDK_INT >= 28 && event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED &&
            event.windowChanges and AccessibilityEvent.WINDOWS_CHANGE_ACTIVE == 0 &&
            event.windowChanges and AccessibilityEvent.WINDOWS_CHANGE_FOCUSED == 0
        ) return
        if (hasSyncVaults && config?.obsidianEnabled == true) {
            // Recents may only change the focused window. Ignore keyboard and overlay packages.
            val focused = composer.destination()?.packageName
            val reported = event.packageName?.toString().takeIf { event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED }
            mods.nativeVaults.foreground(focused ?: reported.orEmpty())
        }
        events.listeners(event.eventType).forEach { it() }
    }

    private fun reconcileForeground() {
        screenTime?.refresh()
        if (!rotationSubscribed) return
        val settings = config ?: return
        val app = composer.destination()?.packageName
        rotation.selectApp(settings.rotationEnabled && app in settings.rotationApps)
    }

    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode !in hardwareKeys || !checkPrivacy()) return false
        return dispatchHardwareKey(event)
    }

    private fun dispatchHardwareKey(event: KeyEvent): Boolean = when (event.keyCode) {
        KeyEvent.KEYCODE_POWER -> {
            gesture.chordKey(event.deviceId, event.keyCode, event.action == KeyEvent.ACTION_DOWN)
            false
        }
        KeyEvent.KEYCODE_VOLUME_UP -> volumeUp(event)
        KeyEvent.KEYCODE_VOLUME_DOWN -> volumeDown(event)
        else -> false
    }

    private fun volumeUp(event: KeyEvent): Boolean {
        val down = event.action == KeyEvent.ACTION_DOWN
        val conflict = gesture.hasOtherKeyDown(event.keyCode)
        gesture.chordKey(event.deviceId, event.keyCode, down)
        if (cancelPresses[event.deviceId] == event.downTime) {
            if (!down) {
                cancelPresses.remove(event.deviceId)
                updatePlatform()
            }
            return true
        }
        if (down) {
            if (event.repeatCount == 0 && quickActions.isOpen) {
                cancelPresses[event.deviceId] = event.downTime
                quickActions.close()
                return true
            }
            if (event.repeatCount == 0 && !conflict && dictation.recording && unlocked()) {
                cancelPresses[event.deviceId] = event.downTime
                dictation.cancel()
                return true
            }
            panelUntil = event.eventTime + 275L
        }
        return false
    }

    private var pendingHome: Destination? = null
    private val homeStore by lazy { com.doview.androidmods.remotesend.RemoteStore(this) }

    private fun homeTarget(): Destination? {
        if (config?.remoteSendEnabled != true || (!homeStore.followsHome() && !homeStore.followsRdp()) ||
            dictation.runId != null) return null
        val target = volumeTarget() ?: return null
        if (target.action == VolumeAction.LOWER_VOLUME) return null
        val destination = composer.destination() ?: return null
        if (target.packageName == com.doview.androidmods.core.remotesend.WINDOWS_APP && homeStore.followsRdp()) {
            return destination.takeIf { composer.livePhoneRdp(it) }
        }
        if (!homeStore.followsHome()) return null
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .resolveActivity(packageManager)?.packageName ?: return null
        return destination.takeIf { target.packageName == launcher && it.packageName == launcher }
    }

    private fun volumeDown(event: KeyEvent): Boolean {
        val device = event.deviceId
        val time = event.downTime
        if (remotePresses[device] == time) {
            if (event.action == KeyEvent.ACTION_UP) {
                remotePresses.remove(device)
                updatePlatform()
            }
            return true
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            remotePresses.remove(device)
            if (config?.remoteSendEnabled == true && !gesture.hasOtherKeyDown(event.keyCode) &&
                unlocked() && RemoteSendActivity.handleVolumeDown()) {
                remotePresses[device] = time
                return true
            }
            if (!gesture.hasOtherKeyDown(event.keyCode) && unlocked()) {
                if (dictation.followingHome) {
                    remotePresses[device] = time
                    dictation.toggle()
                    return true
                }
                homeTarget()?.let { home ->
                    remotePresses[device] = time
                    invokeHardwareShortcut(home = home)
                    return true
                }
            }
        }
        return when (event.action) {
            KeyEvent.ACTION_DOWN -> {
                val repeat = event.repeatCount > 0
                val target = if (repeat) null else volumeTarget()
                when (gesture.keyDown(device, time, repeat, target)) {
                    VolumeDownGesture.Down.PASSTHROUGH -> false
                    VolumeDownGesture.Down.REPEAT -> true
                    VolumeDownGesture.Down.STARTED -> {
                        if (target != null) handleVolumePress(device, time, target)
                        true
                    }
                }
            }
            KeyEvent.ACTION_UP -> {
                val target = gesture.targetFor(device, time)
                when (gesture.keyUp(device, time, event.isCanceled).also { updatePlatform() }) {
                    VolumeDownGesture.Up.PASSTHROUGH -> false
                    VolumeDownGesture.Up.CONSUMED -> true
                    VolumeDownGesture.Up.TAP -> {
                        if (target != null) {
                            val heldMillis = event.eventTime - time
                            val canDictate = target.releaseInvokesDictation(heldMillis) && volumeTarget() == target
                            if (canDictate) invokeHardwareShortcut()
                            else getSystemService(AudioManager::class.java)
                                .adjustVolume(AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI)
                        }
                        true
                    }
                }
            }
            else -> false
        }
    }

    private fun handleVolumePress(device: Int, time: Long, target: VolumeDownGesture.Target) {
        scope.launch {
            var started: Int? = null
            val markRecording: (Int?) -> Unit = { started = it }
            if (target.action != VolumeAction.LOWER_VOLUME && !target.defersDictation) {
                if (target.action == VolumeAction.HOLD) delayUntil(time + VolumeDownGesture.HOLD_MS)
                if (gesture.targetFor(device, time) == target &&
                    (target.action == VolumeAction.TAP || volumeTarget() == target) &&
                    gesture.takeHold(device, time)
                ) {
                    invokeHardwareShortcut(if (target.opensQuickActions) markRecording else null)
                }
            }
            if (!target.opensQuickActions) return@launch
            delayUntil(time + VolumeDownGesture.EXTENDED_HOLD_MS)
            if (!dockEnabled(config) || !unlocked() || composer.passwordFocused() ||
                !gesture.takeExtendedHold(device, time)) return@launch
            if (pendingHardwareResult === markRecording) {
                pendingHardwareUntil = 0L
                pendingHardwareResult = null
            }
            started?.let(dictation::abandonShortcutRecording)
            if (!quickActions.isOpen) quickActions.show(composer.destination())
        }
    }

    private suspend fun delayUntil(uptimeMillis: Long) =
        delay((uptimeMillis - SystemClock.uptimeMillis()).coerceAtLeast(0))

    private fun invokeHardwareShortcut(result: ((Int?) -> Unit)? = null, home: Destination? = null) {
        if (!checkPrivacy() || SystemClock.uptimeMillis() < pendingHardwareUntil) return
        if (dictation.toggle(allowFallback = true, home = home)) {
            result?.invoke(dictation.runId)
            return
        }
        pendingHome = home
        pendingHardwareResult = result
        pendingHardwareUntil = SystemClock.uptimeMillis() + 2_000
        runCatching {
            startActivity(Intent(this, DictationShortcutActivity::class.java).apply {
                action = DictationShortcutActivity.HARDWARE_ACTION
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
            })
        }.onFailure {
            pendingHardwareUntil = 0L
            pendingHardwareResult = null
        }
    }

    private fun volumeTarget(): VolumeDownGesture.Target? {
        val state = config ?: return null
        val dictationShortcut = state.dictation.enabled && state.dictation.volumeEnabled
        val dock = dockEnabled(state)
        if ((!dock && !dictationShortcut) || !unlocked()) return null
        if (dock && quickActions.isOpen) return null
        val root = composer.root()
        if (root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.isPassword == true) return null
        val pkg = root?.packageName?.toString()
        val action = dictationVolumeAction(state.dictation, pkg, root)
        if (action == VolumeAction.LOWER_VOLUME && !dock) return null
        return VolumeDownGesture.Target(pkg, action, dock, dictation.runId)
    }

    private fun dictationVolumeAction(
        settings: DictationSettings,
        pkg: String?,
        root: AccessibilityNodeInfo?,
    ): VolumeAction {
        if (!settings.enabled || !settings.volumeEnabled) return VolumeAction.LOWER_VOLUME
        val callAudioActive = (settings.preserveCallVolume || settings.volumeRules[pkg] == VolumeAction.LOWER_VOLUME_DURING_CALL) &&
            getSystemService(AudioManager::class.java).mode in CALL_AUDIO_MODES
        val recording = dictation.recording
        val action = settings.volumeAction(pkg, callAudioActive,
            panelVisible = !recording && volumePanelVisible(), recording = recording)
        if (action != VolumeAction.LOWER_VOLUME && settings.foregroundMedia && pkg != null &&
            (ForegroundMediaAccess.isPlaying(this, pkg) ||
                root != null && InAppPlaybackControls.isPlaying(
                    root, pkg, getSystemService(AudioManager::class.java),
                ))
        ) return VolumeAction.LOWER_VOLUME
        return action
    }

    private fun volumePanelVisible(): Boolean = SystemClock.uptimeMillis() < panelUntil || windows.any { window ->
        if (window.type != AccessibilityWindowInfo.TYPE_SYSTEM) return@any false
        if (window.title?.toString() in PANEL_TITLES) return@any true
        val root = window.root ?: return@any false
        Composer.nodes(root, 24).any { it.viewIdResourceName?.substringAfterLast('/') in PANEL_IDS }
    }

    private fun unlocked() = checkPrivacy() && getSystemService(PowerManager::class.java).isInteractive &&
        !getSystemService(KeyguardManager::class.java).isKeyguardLocked

    private fun canRecoverShizuku(requireInteractive: Boolean = true, checkInterruption: Boolean = true): Boolean {
        val state = config ?: return false
        return active === this && checkPrivacy() && state.recoveryEnabled && state.recoveryAutoStartShizuku &&
            (if (requireInteractive) unlocked() else !getSystemService(KeyguardManager::class.java).isKeyguardLocked) &&
            phoneControl?.hasSession != true && !gesture.hasConsumedPresses() &&
            (!state.dictation.enabled || dictation.runId == null) &&
            (!dockEnabled(state) || !quickActions.isOpen) &&
            (!checkInterruption || recoveryGuard.safeToInterrupt())
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!checkPrivacy()) return
        if (config?.dictation?.enabled == true) dictation.repositionOverlay()
        if (dockEnabled(config)) quickActions.repositionDock()
        phoneControl?.reposition()
    }

    override fun onInterrupt() {
        screenTime?.refresh()
        if (dockEnabled(config)) quickActions.close()
        dictation.cancel(animated = false)
    }

    override fun onDestroy() {
        recoveryGuard.observe(false)
        screenTime?.close()
        screenTime = null
        if (observingProfiles) unregisterReceiver(profileChanges)
        if (active === this) active = null
        phoneControl?.close()
        phoneControl = null
        if (rotationSubscribed) rotation.selectApp(false)
        if (dockEnabled(config)) quickActions.close()
        dictation.cancel(animated = false)
        gesture.clear()
        scope.cancel()
        super.onDestroy()
    }

    private fun dockEnabled(state: ModsConfig?) = state?.let { it.clipboardEnabled || it.remoteSendEnabled || (it.obsidianEnabled && hasSyncVaults) } == true

    companion object {
        internal fun canOfferShizukuRecovery() = active != null

        internal suspend fun recoverShizuku(
            launch: Intent, onStart: suspend () -> Unit, ready: suspend () -> Boolean,
        ): Boolean? {
            val service = active?.takeIf { it.canRecoverShizuku(requireInteractive = false) } ?: return null
            onStart()
            if (!service.canRecoverShizuku(requireInteractive = false)) return null
            if (!service.unlocked()) {
                if (!ShizukuWakeActivity.open(service)) return false
                val woke = withTimeoutOrNull(3_000L) {
                    while (!service.unlocked()) {
                        if (!service.canRecoverShizuku(requireInteractive = false)) return@withTimeoutOrNull false
                        delay(50L)
                    }
                    true
                } == true
                if (!woke) return false
            }
            return ShizukuRecovery(service,
                available = { service.canRecoverShizuku(checkInterruption = false) },
                safeToInterrupt = service.recoveryGuard::safeToInterrupt,
            ).start(launch, ready)
        }

        internal fun pasteQuickImage(origin: Destination, clip: android.content.ClipData) {
            active?.takeIf { it.unlocked() && it.config?.clipboardEnabled == true }?.quickActions?.pasteImage(origin, clip)
        }

        internal fun pasteImageToolText(origin: Destination, text: String): Boolean {
            val service = active?.takeIf { it.config?.clipboardEnabled == true && it.unlocked() } ?: return false
            service.scope.launch {
                val available = withTimeoutOrNull(900) {
                    while (service.composer.destination() != origin) delay(20)
                    true
                } == true
                val inserted = available && service.config?.clipboardEnabled == true && service.unlocked() &&
                    !service.composer.passwordFocused() && service.composer.pasteText(origin, text) { _, _ -> }
                if (!inserted && service.screenAllowedNow()) {
                    service.composer.copy(text)
                    android.widget.Toast.makeText(service, "The original app couldn’t paste. Text copied.",
                        android.widget.Toast.LENGTH_SHORT).show()
                }
            }
            return true
        }

        internal fun openKeyboardTools(packageName: String, images: Boolean): Boolean {
            val service = active?.takeIf { it.unlocked() && it.config?.clipboardEnabled == true } ?: return false
            val origin = service.composer.destination()?.takeIf { it.packageName == packageName } ?: return false
            if (service.composer.passwordFocused()) return false
            if (images) service.quickActions.showImagePaste(origin) else service.quickActions.showClipboard(origin)
            return true
        }

        internal fun openClipboard(): Boolean {
            val service = active?.takeIf { it.unlocked() && it.config?.clipboardEnabled == true } ?: return false
            service.quickActions.showClipboard(null)
            return true
        }

        @Volatile private var active: ModsAccessibilityService? = null
        private val hardwareKeys = setOf(KeyEvent.KEYCODE_POWER, KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN)
        private val FOREGROUND_EVENTS = listOf(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED, AccessibilityEvent.TYPE_WINDOWS_CHANGED)
        private val PANEL_TITLES = setOf("VolumeDialogImpl", "VolumeStarStandardWindow")
        private val PANEL_IDS = setOf("volume_dialog", "volume_panel_view", "volume_row_slider", "volume_seekbar", "volume_star_row_container")
        private val CALL_AUDIO_MODES = setOf(
            AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION,
            AudioManager.MODE_CALL_REDIRECT, AudioManager.MODE_COMMUNICATION_REDIRECT,
        )

        fun isConnected() = active != null

        internal fun captureText(result: (String?) -> Unit): (() -> Unit)? =
            active?.takeIf { it.unlocked() }?.dictation?.captureText(result = result)

        internal fun captureRemoteText(controls: RemoteDictationControls?, result: (String?) -> Unit): (() -> Unit)? =
            active?.takeIf { it.unlocked() && it.config?.remoteSendEnabled == true }?.dictation?.captureText(fullText = true, remote = controls, result = result)

        internal fun stopRemoteText() {
            active?.dictation?.stopFullTextCapture()
        }

        internal fun phoneControlCommand(method: String, id: String, argument: String, seconds: Int): String {
            val service = active ?: return "accessibility_unavailable"
            if (!service.checkPrivacy()) return "screen_unavailable"
            if (service.config == null) return "settings_unavailable"
            if (service.config?.phoneControlEnabled != true) return "disabled"
            val runtime = service.phoneControl ?: run {
                if (method !in listOf("begin", "message", "ask")) return "idle"
                PhoneControlRuntime(service).also { service.phoneControl = it }
            }
            return runtime.command(method, id, argument, seconds, service.unlocked()).also {
                if (runtime.hasSession) service.watchSession()
            }
        }

        fun consumeHardwareShortcut() {
            val service = active ?: return
            val expires = service.pendingHardwareUntil
            service.pendingHardwareUntil = 0L
            val result = service.pendingHardwareResult
            service.pendingHardwareResult = null
            val home = service.pendingHome
            service.pendingHome = null
            if (SystemClock.uptimeMillis() < expires && service.unlocked()) {
                if (home == null) {
                    if (launchShortcut()) result?.invoke(service.dictation.runId)
                } else if (service.config?.remoteSendEnabled == true) service.dictation.toggle(home = home)
            }
        }

        fun launchShortcut(): Boolean = active?.let { service ->
            if (service.unlocked() && service.config?.dictation?.enabled == true) {
                service.dictation.toggle(home = service.homeTarget()?.takeIf {
                    it.packageName == com.doview.androidmods.core.remotesend.WINDOWS_APP
                })
                true
            } else false
        } ?: false
    }
}
