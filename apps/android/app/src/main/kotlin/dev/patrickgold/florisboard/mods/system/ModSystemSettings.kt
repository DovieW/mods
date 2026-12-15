package dev.patrickgold.florisboard.mods.system

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings

internal object ModSystemSettings {
    fun permissionIntent(context: Context) = Intent(
        Settings.ACTION_MANAGE_WRITE_SETTINGS,
        Uri.fromParts("package", context.packageName, null),
    )

    fun readSwitch(context: Context, key: String): Boolean =
        Settings.System.getInt(context.contentResolver, key, 0) == 1

    fun writeSwitch(context: Context, key: String, enabled: Boolean): Boolean = try {
        Settings.System.canWrite(context) &&
            Settings.System.putInt(context.contentResolver, key, if (enabled) 1 else 0)
    } catch (_: SecurityException) {
        // Android can revoke the grant between canWrite and putInt.
        false
    }
}
