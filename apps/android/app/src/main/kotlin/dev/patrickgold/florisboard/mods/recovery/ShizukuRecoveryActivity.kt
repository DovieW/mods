package dev.patrickgold.florisboard.mods.recovery

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle

/** A private task root so recovery can yield to the previous app without sending global Back. */
class ShizukuRecoveryActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val task = active
        if (task == null || task.id != intent.getLongExtra(REQUEST, 0) || !task.allowed()) {
            finishAndRemoveTask()
            return
        }
        task.root = this
        if (state == null) {
            // Leave the launcher flags and category behind. The manager must be a child of this task.
            try {
                startActivity(Intent().setClassName(RecoveryReminders.SHIZUKU, MAIN)
                    .addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION))
            } catch (_: RuntimeException) {
                finishAndRemoveTask()
            }
        }
    }

    internal class Task(val id: Long, val allowed: () -> Boolean) : AutoCloseable {
        var root: ShizukuRecoveryActivity? = null
        fun background() {
            val activity = root ?: return
            if (!activity.moveTaskToBack(true)) {
                // Android can reject the move during a task transition. Retry once,
                // only on the private task and only if it still belongs to this attempt.
                activity.window.decorView.post {
                    if (active === this && root === activity) activity.moveTaskToBack(true)
                }
            }
        }

        override fun close() {
            if (active === this) active = null
            root?.finishAndRemoveTask()
            root = null
        }
    }

    internal companion object {
        const val MAIN = "moe.shizuku.manager.MainActivity"
        private const val REQUEST = "recovery_request"
        private var nextId = 0L
        private var active: Task? = null

        // Recovery attempts and Activity callbacks are serialized on the main thread.
        fun open(context: Context, allowed: () -> Boolean): Task? {
            if (active != null) return null
            val task = Task(++nextId, allowed)
            active = task
            return try {
                context.startActivity(Intent(context, ShizukuRecoveryActivity::class.java)
                    .putExtra(REQUEST, task.id)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or Intent.FLAG_ACTIVITY_NO_ANIMATION))
                task
            } catch (_: RuntimeException) {
                task.close()
                null
            }
        }
    }
}
