package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityNodeInfo
import dev.patrickgold.florisboard.dictate.overlay.ForegroundMediaAccess

// Keep the check local. No camera frames, audio samples, or field contents are read.
internal class RecoveryGuard(private val service: AccessibilityService) {
    private val camera by lazy { service.getSystemService(CameraManager::class.java) }
    private var observer: CameraManager.AvailabilityCallback? = null
    private val cameras = CameraAvailability()

    // Callbacks and recovery both run on the main thread. Ignore late callbacks after teardown.
    fun observe(enabled: Boolean) {
        if (!enabled) {
            val old = observer ?: return
            observer = null
            cameras.reset()
            runCatching { camera.unregisterAvailabilityCallback(old) }
        } else if (observer == null) {
            val callback = object : CameraManager.AvailabilityCallback() {
                override fun onCameraAvailable(id: String) {
                    if (observer === this) cameras.available(id)
                }
                override fun onCameraUnavailable(id: String) {
                    if (observer === this) cameras.busy(id)
                }
            }
            runCatching {
                // Wait for initial availability before allowing automatic launches.
                cameras.waitFor(camera.cameraIdList)
                camera.registerAvailabilityCallback(callback, Handler(Looper.getMainLooper()))
                observer = callback
            }.onFailure { cameras.reset() }
        }
    }

    fun safeToInterrupt(): Boolean = runCatching {
        if (observer == null || cameras.inUse) return false
        val audio = service.getSystemService(AudioManager::class.java)
        if (audio.mode != AudioManager.MODE_NORMAL || audio.activeRecordingConfigurations.isNotEmpty()) return false
        val root = service.rootInActiveWindow ?: return false
        val pkg = root.packageName?.toString() ?: return false
        if (protectedRecoveryApp(pkg) || root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.isPassword == true)
            return false
        !ForegroundMediaAccess.isPlaying(service, pkg) && !InAppPlaybackControls.isPlaying(root, pkg, audio)
    }.getOrDefault(false)
}

// Protect the preview and gaps between clips, even before the camera callback arrives.
internal fun protectedRecoveryApp(pkg: String): Boolean = pkg.isBlank() ||
    pkg == "com.sec.android.app.camera" || pkg == "com.samsung.android.app.camera" ||
    pkg == "com.google.android.GoogleCamera" || pkg == "com.android.camera" ||
    pkg == "com.android.camera2" || pkg == "net.sourceforge.opencamera" ||
    pkg == "com.sec.android.app.voicenote" || pkg == "com.google.android.apps.recorder" ||
    pkg == "com.android.permissioncontroller" || pkg == "com.google.android.permissioncontroller" ||
    pkg == "com.android.systemui" || pkg == "com.samsung.android.incallui" || pkg == "com.android.incallui"

internal class CameraAvailability {
    private val unavailable = mutableSetOf<String>()
    val inUse get() = unavailable.isNotEmpty()
    fun waitFor(ids: Array<String>) { unavailable.addAll(ids) }
    fun available(id: String) { unavailable.remove(id) }
    fun busy(id: String) { unavailable.add(id) }
    fun reset() { unavailable.clear() }
}
