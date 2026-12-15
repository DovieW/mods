package dev.patrickgold.florisboard.dictate.overlay

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Build
import android.service.notification.NotificationListenerService
import androidx.core.app.NotificationManagerCompat

/**
 * Provides an Android-authorized component for querying media sessions. No notification callbacks
 * are used.
 */
class ForegroundMediaAccess : NotificationListenerService() {
    override fun onListenerConnected() {
        connected = true
    }

    override fun onListenerDisconnected() {
        connected = false
    }

    override fun onDestroy() {
        connected = false
        super.onDestroy()
    }

    companion object {
        private var connected = false

        fun component(context: Context) = ComponentName(context, ForegroundMediaAccess::class.java)

        fun isAllowed(context: Context): Boolean =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                context.getSystemService(NotificationManager::class.java)
                    .isNotificationListenerAccessGranted(component(context))
            } else {
                context.packageName in NotificationManagerCompat.getEnabledListenerPackages(context)
            }

        fun isPlaying(context: Context, foregroundPackage: String): Boolean {
            if (!connected) return false
            val sessions = context.getSystemService(MediaSessionManager::class.java)
            return try {
                sessions.getActiveSessions(component(context)).any { controller ->
                    controller.packageName == foregroundPackage &&
                        controller.playbackState?.state == PlaybackState.STATE_PLAYING
                }
            } catch (_: SecurityException) {
                // Revocation may reach the media service before the disconnection callback.
                false
            }
        }
    }
}
