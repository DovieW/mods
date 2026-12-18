package com.doview.androidmods.obsidian

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import com.doview.androidmods.mods
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun NativeVaults.updateSchedule(enabled: Boolean) {
    val jobs = app.getSystemService(JobScheduler::class.java)
    val id = 7481
    if (!enabled || vaults.value.none { it.automatic }) {
        jobs.cancel(id)
    } else if (jobs.getPendingJob(id) == null) {
        val job = JobInfo.Builder(id, ComponentName(app, VaultSyncJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(15 * 60_000L)
            .setPersisted(true)
            .build()
        if (jobs.schedule(job) != JobScheduler.RESULT_SUCCESS)
            throw VaultProblem("Android could not schedule sync. Try again later.")
    }
}

class VaultSyncJob : JobService() {
    private var job: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        job = mods.appScope.launch {
            try {
                if (mods.config.first { it != null }?.obsidianEnabled == true)
                    withContext(Dispatchers.IO) { mods.nativeVaults.backgroundSync() }
            } finally {
                if (job != null) jobFinished(params, false)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        job?.cancel()
        job = null
        return false
    }
}
