package com.doview.androidmods.obsidian

import android.app.job.*
import android.content.*
import android.net.*
import android.os.*
import com.doview.androidmods.mods
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

internal fun online(context: Context, wifi: Boolean = false): Boolean {
    val cm = context.getSystemService(ConnectivityManager::class.java)
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
        (!wifi || caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))
}

internal fun cancelJobs(context: Context, item: NativeVault) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    for (reason in listOf("Interval", "Reconcile", "Active", "Open", "Leave")) scheduler.cancel(vaultJobId(item.id, reason))
}

private fun NativeVaults.schedule(item: NativeVault?, reason: String, seconds: Int = 0) {
    val periodic = reason == "Interval" || reason == "Reconcile"
    val manual = reason == "Manual"
    val scheduler = app.getSystemService(JobScheduler::class.java)
    val id = if (manual && item == null) 7482 else vaultJobId(checkNotNull(item).id, reason)
    // Replacing a running job cancels it, even when the replacement has identical extras.
    if ((reason == "Open" || reason == "Active") && scheduler.getPendingJob(id) != null) return
    val options = item?.options ?: SyncOptions()
    val extras = PersistableBundle().apply { putString("vault", item?.id); putString("reason", reason) }
    val builder = JobInfo.Builder(id, ComponentName(app, VaultSyncJob::class.java)).setExtras(extras)
    if (!manual) {
        builder.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setRequiresBatteryNotLow(options.battery).setPersisted(true)
        if (options.wifi && Build.VERSION.SDK_INT >= 28) builder.setRequiredNetwork(NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build())
    }
    if (periodic) builder.setPeriodic(options.period(reason) * 60_000L)
    else if (manual) builder.setOverrideDeadline(0) else builder.setMinimumLatency(seconds * 1000L)
    if (scheduler.schedule(builder.build()) != JobScheduler.RESULT_SUCCESS)
        throw VaultProblem("Android could not schedule sync. Check background settings.")
}

internal fun NativeVaults.manual(item: NativeVault? = null) {
    runCatching { schedule(item, "Manual") }.onFailure { notice.value = "Could not queue sync." }
}

internal fun NativeVaults.queue(item: NativeVault, reason: String, seconds: Int) {
    if (app.config.value?.obsidianEnabled == true && vaults.value.any { it.id == item.id && it.automatic })
        schedule(item, reason, seconds)
}

internal fun NativeVaults.updateSchedule(enabled: Boolean, changed: String? = null) {
    val scheduler = app.getSystemService(JobScheduler::class.java)
    scheduler.cancel(7481)
    if (!enabled) {
        scheduler.allPendingJobs.filter { it.service.className == VaultSyncJob::class.java.name }.forEach { scheduler.cancel(it.id) }
        vaults.value.forEach { clearAlert(app, it) }
    } else for (item in vaults.value) {
        if (item.id == changed || !item.automatic) cancelJobs(app, item)
        if (item.time > 0 && item.automatic) for (reason in listOf("Interval", "Reconcile")) {
            val minutes = item.options.period(reason)
            val job = scheduler.getPendingJob(vaultJobId(item.id, reason))
            if (minutes == 0) job?.let { scheduler.cancel(it.id) }
            else if (job?.intervalMillis != minutes * 60_000L) schedule(item, reason)
        }
    }
    polling.refresh(enabled)
    refreshWidget(app)
}

class VaultBoot : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val pending = goAsync()
        context.mods.nativeVaults.trigger("Boot").invokeOnCompletion { pending.finish() }
    }
}

class VaultSyncJob : JobService() {
    private val tasks = mutableMapOf<Int, Job>()
    override fun onStartJob(params: JobParameters): Boolean {
        val task = mods.appScope.launch(start = CoroutineStart.LAZY) {
            var retry = false
            try {
                if (mods.config.first { it != null }?.obsidianEnabled == true) withContext(Dispatchers.IO) {
                    val client = mods.nativeVaults
                    val id = params.extras.getString("vault")
                    val reason = params.extras.getString("reason") ?: "Interval"
                    val item = client.vaults.value.find { it.id == id }
                    if (reason == "Active" && !client.polling.interactive()) return@withContext
                    if (reason != "Manual" && item?.options?.wifi == true && !online(applicationContext, true)) {
                        retry = true
                    } else {
                        while (!client.backgroundSync(id, reason)) client.progress.first { it == null }
                    }
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { retry = true }
            finally {
                if (tasks[params.jobId] == coroutineContext[Job]) {
                    tasks.remove(params.jobId)
                    jobFinished(params, retry)
                }
            }
        }
        tasks[params.jobId] = task
        task.start()
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean {
        tasks.remove(params.jobId)?.cancel()
        return true
    }
}
