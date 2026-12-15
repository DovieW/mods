package com.doview.androidmods.platform

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import androidx.activity.ComponentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun Context.removeEmptyTaskCards(vararg activities: Class<out ComponentActivity>) {
    if (Build.VERSION.SDK_INT < 29) return
    val components = activities.map { ComponentName(this, it) }.toSet()
    withContext(Dispatchers.IO) {
        getSystemService(ActivityManager::class.java).appTasks.forEach { task ->
            runCatching {
                val info = task.taskInfo
                if (info.baseIntent.component in components && info.numActivities == 0) task.finishAndRemoveTask()
            }
        }
    }
}

internal fun ComponentActivity.closeTransientTask() {
    if (isTaskRoot) finishAndRemoveTask() else finish()
}
