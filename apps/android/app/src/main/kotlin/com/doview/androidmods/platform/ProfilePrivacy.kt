package com.doview.androidmods.platform

import android.accessibilityservice.AccessibilityService
import android.os.Build
import android.os.Process
import android.os.UserHandle
import android.os.UserManager

/**
 * Window package names cannot distinguish clones in a private profile. Do not fetch a
 * node to decide. Require every other associated profile to be stopped, even in split
 * screen. Keep checking previously visible handles if the platform hides a profile.
 */
internal class ProfilePrivacy(private val users: UserManager) {
    private val owner = Process.myUserHandle()
    private val others = mutableSetOf<UserHandle>()
    @Volatile private var enteringFolder = false

    fun onWindowPackage(pkg: CharSequence?) {
        if (pkg.isNullOrEmpty()) return
        enteringFolder = pkg.toString() in folderPackages
    }

    @Synchronized
    fun allowed(): Boolean {
        if (enteringFolder) return false
        return try {
            if (Build.VERSION.SDK_INT >= 33 && users.isProfile) return false
            val profiles = users.userProfiles
            if (owner !in profiles) return false
            others.addAll(profiles.filterNot { it == owner })
            others.none(users::isUserRunningOrStopping)
        } catch (_: RuntimeException) {
            false
        }
    }

    private companion object {
        val folderPackages = setOf("com.samsung.knox.securefolder", "com.samsung.android.knox.containeragent",
            "com.samsung.android.knox.containercore")
    }
}

internal fun AccessibilityService.screenAllowed() =
    (this as? ModsAccessibilityService)?.screenAllowedNow() == true
