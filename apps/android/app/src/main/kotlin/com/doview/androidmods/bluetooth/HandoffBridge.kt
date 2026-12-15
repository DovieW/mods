package com.doview.androidmods.bluetooth

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal object HandoffBridge {
    const val PERMISSION = "com.termux.permission.RUN_COMMAND"
    private const val ACTION = "com.doview.androidmods.bluetooth.RESULT"
    private val requests = mutableMapOf<String, CompletableDeferred<String?>>()

    suspend fun run(context: Context, command: String, address: String? = null, timeoutMillis: Long = 8_500): String? =
        withContext(Dispatchers.Main.immediate) {
            val id = UUID.randomUUID().toString()
            val result = CompletableDeferred<String?>()
            val callback = PendingIntent.getBroadcast(context, 0,
                Intent(context, HandoffBridgeReceiver::class.java).setAction(ACTION)
                    .setData(Uri.fromParts("mods-bluetooth", id, null)),
                PendingIntent.FLAG_ONE_SHOT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            requests[id] = result
            try {
                val request = Intent("com.termux.RUN_COMMAND").setClassName("com.termux", "com.termux.app.RunCommandService")
                    .putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/home/.local/bin/termux-bluetooth-handoff")
                    .putExtra("com.termux.RUN_COMMAND_ARGUMENTS", listOfNotNull(command, address).toTypedArray())
                    .putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
                    .putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", callback)
                if (runCatching { context.startService(request) }.getOrNull() == null) return@withContext null
                withTimeoutOrNull(timeoutMillis) { result.await() }
            } finally {
                callback.cancel()
                requests.remove(id)
            }
        }

    fun receive(intent: Intent) {
        if (intent.action != ACTION) return
        val response = requests.remove(intent.data?.schemeSpecificPart) ?: return
        val result = intent.getBundleExtra("result")
        if (result?.getInt("err", Int.MIN_VALUE) != Activity.RESULT_OK || result.getInt("exitCode", -1) != 0) {
            response.complete(null)
            return
        }
        val report = result.getString("stdout").orEmpty() + "\n" + result.getString("stderr").orEmpty()
        response.complete(report.lineSequence().firstOrNull { it.startsWith("BLUETOOTH_HANDOFF=") }
            ?.substringAfter('=')?.takeIf { it.matches(Regex("[a-z_]{1,20}")) } ?: "ok")
    }
}

class HandoffBridgeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = HandoffBridge.receive(intent)
}
