package com.doview.androidmods.keyboard

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Only explicit choices are stored. An update or reinstall returns to MIME negotiation. */
internal class ImagePreferences(private val context: Context) {
    private val store by lazy { context.getSharedPreferences("keyboard-image-route-v1", Context.MODE_PRIVATE) }

    @Suppress("DEPRECATION")
    private fun revision(pkg: String): String? = try {
        val info = context.packageManager.getPackageInfo(pkg, 0)
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        "$code/${info.lastUpdateTime}"
    } catch (_: PackageManager.NameNotFoundException) { null }

    fun clipboardOnly(pkg: String): Boolean {
        val selected = store.getString(pkg, null) ?: return false
        return selected == revision(pkg)
    }

    fun toggle(pkg: String): String {
        val version = revision(pkg) ?: return "Android could not identify this app version"
        if (store.getString(pkg, null) == version) {
            store.edit().remove(pkg).apply()
            return "Automatic images restored for this app"
        }
        store.edit().putString(pkg, version).apply()
        return "Using clipboard paste until this app updates"
    }
}
