package com.doview.androidmods.obsidian

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import androidx.core.content.IntentCompat

internal data class SharedCapture(val text: String, val attachments: List<Uri>, val mimeType: String) {
    companion object {
        fun from(context: Context, intent: Intent): SharedCapture? {
            val type = intent.type ?: return null
            if (intent.action !in setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return null
            return try {
                val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().trim().take(32_000)
                val streams = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                    IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                } else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
                val clip = intent.clipData
                if (streams.size > 20 || (clip?.itemCount ?: 0) > 20) return null
                val attachments = (streams + (0 until (clip?.itemCount ?: 0)).mapNotNull { clip?.getItemAt(it)?.uri }).distinct()
                if (attachments.size > 20 || attachments.any { !isGranted(context, it) }) return null
                if (text.isBlank() && attachments.isEmpty()) return null
                SharedCapture(text, attachments, type)
            } catch (_: RuntimeException) {
                null
            }
        }

        private fun isGranted(context: Context, uri: Uri): Boolean =
            uri.scheme == ContentResolver.SCHEME_CONTENT && !uri.authority.isNullOrBlank() &&
                uri.authority != context.packageName && uri.authority?.startsWith(context.packageName + ".") == false &&
                context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
                PackageManager.PERMISSION_GRANTED
    }
}
