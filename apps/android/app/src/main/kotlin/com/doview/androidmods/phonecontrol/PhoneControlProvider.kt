package com.doview.androidmods.phonecontrol

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.doview.androidmods.platform.ModsAccessibilityService
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** A control-session protocol for the authorized Android shell. It executes no device commands. */
class PhoneControlProvider : ContentProvider() {
    override fun onCreate() = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        // ContentProvider.call does not distinguish read and write permissions for its methods.
        if (Binder.getCallingUid() != SHELL_UID) throw SecurityException("Android shell required")
        requireNotNull(context).enforceCallingPermission("android.permission.DUMP", "Authorized Android shell required")
        val id = arg?.takeIf(TOKEN::matches) ?: return result("invalid")
        val argument: String
        val seconds: Int
        when (method) {
            "begin" -> {
                argument = extras?.getString("purpose")?.trim().orEmpty()
                seconds = extras?.getInt("seconds") ?: 0
                if (seconds !in 5..300 || argument.length !in 1..90 ||
                    argument.any { it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() }
                ) return result("invalid")
            }
            "message", "ask" -> {
                argument = extras?.getString("text")?.trim().orEmpty()
                seconds = 0
                if (argument.length !in 1..160 || argument.any { it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() }) {
                    return result("invalid")
                }
            }
            "claim", "complete" -> {
                argument = extras?.getString("step")?.takeIf(TOKEN::matches) ?: return result("invalid")
                seconds = 0
            }
            "status", "end" -> {
                argument = ""
                seconds = 0
            }
            else -> return result("invalid")
        }
        val task = FutureTask { ModsAccessibilityService.phoneControlCommand(method, id, argument, seconds) }
        if (!Handler(Looper.getMainLooper()).post(task)) return result("unavailable")
        return try {
            result(task.get(2, TimeUnit.SECONDS))
        } catch (_: TimeoutException) {
            task.cancel(false)
            result("unavailable")
        } catch (_: InterruptedException) {
            task.cancel(false)
            Thread.currentThread().interrupt()
            result("unavailable")
        }
    }

    private fun result(status: String) = Bundle().apply { putString("state", status) }

    override fun query(uri: Uri, columns: Array<out String>?, selection: String?, args: Array<out String>?, order: String?): Cursor? =
        throw UnsupportedOperationException()

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?): Int =
        throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?): Int = throw UnsupportedOperationException()

    private companion object {
        const val SHELL_UID = 2000
        val TOKEN = Regex("[a-f0-9]{32}")
    }
}
