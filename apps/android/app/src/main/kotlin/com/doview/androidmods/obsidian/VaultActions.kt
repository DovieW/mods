package com.doview.androidmods.obsidian

import android.app.*
import android.appwidget.*
import android.content.*
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.RemoteViews
import android.widget.Toast
import com.doview.androidmods.mods
import dev.patrickgold.florisboard.R
import dev.patrickgold.florisboard.app.FlorisAppActivity
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal fun vaultIntent(context: Context) = Intent(context, FlorisAppActivity::class.java)
    .putExtra("screen", "obsidian-sync").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

private fun view(item: NativeVault) = Intent(Intent.ACTION_VIEW, Uri.Builder().scheme("obsidian")
    .authority("open").appendQueryParameter("vault", item.name).build()).setPackage("md.obsidian")
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

internal fun openVault(context: Context, item: NativeVault) {
    try { context.startActivity(view(item)) }
    catch (_: ActivityNotFoundException) { Toast.makeText(context, "Install Obsidian to open this vault.", Toast.LENGTH_SHORT).show() }
}

internal fun pin(context: Context, item: NativeVault) {
    val manager = context.getSystemService(ShortcutManager::class.java)
    val info = ShortcutInfo.Builder(context, "obsidian-${item.id}").setShortLabel(item.name)
        .setIcon(Icon.createWithResource(context, R.drawable.mods_icon_obsidian)).setIntent(view(item)).build()
    if (!manager.isRequestPinShortcutSupported || !manager.requestPinShortcut(info, null))
        Toast.makeText(context, "This launcher cannot pin shortcuts.", Toast.LENGTH_SHORT).show()
}

private const val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
private fun dashboard(context: Context) = PendingIntent.getActivity(context, 7481, vaultIntent(context), flags)
private fun syncAction(context: Context, id: String? = null) = PendingIntent.getBroadcast(context, 0,
    Intent(context, VaultRetry::class.java).setAction(id ?: "all"), flags)

class VaultRetry : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        context.mods.appScope.launch {
            try {
                if (context.mods.config.first { it != null }?.obsidianEnabled != true) return@launch
                val client = context.mods.nativeVaults
                if (intent.action == "all") client.manual()
                else client.vaults.value.find { it.id == intent.action }?.let { client.manual(it) }
            } finally { pending.finish() }
        }
    }
}

internal fun clearAlert(context: Context, item: NativeVault) =
    context.getSystemService(NotificationManager::class.java).cancel(item.id, 7481)

internal fun alert(context: Context, item: NativeVault, reason: String) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (!manager.areNotificationsEnabled()) return
    val channel = "vault-sync"
    manager.createNotificationChannel(NotificationChannel(channel, "Vault sync errors", NotificationManager.IMPORTANCE_DEFAULT))
    val message = Notification.Builder(context, channel).setSmallIcon(R.drawable.mods_icon_obsidian)
        .setContentTitle("${item.name} needs attention").setContentText(reason)
        .setStyle(Notification.BigTextStyle().bigText(reason)).setVisibility(Notification.VISIBILITY_SECRET)
        .setAutoCancel(true).setOnlyAlertOnce(true).setContentIntent(dashboard(context))
        .addAction(Notification.Action.Builder(null as Icon?, "Review", dashboard(context)).build())
    if (item.time > 0) message.addAction(Notification.Action.Builder(null as Icon?, "Retry", syncAction(context, item.id)).build())
    try { manager.notify(item.id, 7481, message.build()) } catch (_: SecurityException) { /* Status remains in the dashboard. */ }
}

class VaultTile : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = if (mods.config.value?.obsidianEnabled == false) Tile.STATE_UNAVAILABLE else Tile.STATE_INACTIVE
            updateTile()
        }
    }
    override fun onClick() {
        super.onClick()
        unlockAndRun { syncAction(this).send() }
    }
}

class VaultWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        refreshWidget(context)
    }
}

internal fun refreshWidget(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    val target = ComponentName(context, VaultWidget::class.java)
    if (manager.getAppWidgetIds(target).isEmpty()) return
    val items = context.mods.nativeVaults.vaults.value
    val status = when {
        context.mods.config.value?.obsidianEnabled != true -> "Obsidian disabled"
        items.isEmpty() -> "Add a vault"
        else -> items.joinToString("\n") {
            it.name + " · " + when {
                it.needsAttention -> "Review"
                it.time == 0L -> "Clone incomplete"
                it.pending -> "Pending"
                else -> java.text.DateFormat.getDateTimeInstance(3, 3).format(java.util.Date(it.time))
            }
        }
    }
    manager.updateAppWidget(target, RemoteViews(context.packageName, R.layout.vault_widget).apply {
        setTextViewText(R.id.vault_status, status)
        setOnClickPendingIntent(R.id.vault_status, dashboard(context))
        setOnClickPendingIntent(R.id.vault_sync, syncAction(context))
    })
}
