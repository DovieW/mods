package com.doview.androidmods.notifications

import android.app.PendingIntent
import android.content.Context
import android.os.Build
import android.content.ComponentName
import android.service.notification.NotificationListenerService
import android.os.UserManager
import com.doview.androidmods.ModsApplication
import com.doview.androidmods.core.*
import com.doview.androidmods.settings.ProviderUse
import com.doview.androidmods.ui.notice
import java.time.ZonedDateTime
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class NotificationRuntime(private val app: ModsApplication) {
    val history by lazy { NotificationHistory.open(app) }
    private val dao get() = history.notices()
    private val preferences = NoticePreferences(app)
    val local = preferences.state
    val connected = MutableStateFlow(false)
    val problem = MutableStateFlow<String?>(null)
    val lastRefresh = MutableStateFlow(0L)
    val summarizing = MutableStateFlow<Set<Long>>(emptySet())
    private val mutex = Mutex()
    private var policy = NotificationPolicy(NotificationSettings())
    @Volatile private var listener: NoticeListener? = null
    // Android can deliver in-flight or regrouped posts from before a listener was granted.
    // A reconnect or an opt-in must never import the old notification shade.
    @Volatile private var connectedAt = Long.MAX_VALUE
    @Volatile private var enabledAt = Long.MAX_VALUE
    private val includedAt = mutableMapOf<String, Long>()
    private val scope get() = app.appScope
    private val summaries = mutableMapOf<Long, Job>()
    private val posts = Channel<suspend () -> Unit>(256)
    private val consumer by lazy {
        scope.launch(Dispatchers.IO) { for (action in posts) serialized(action) }
    }

    private suspend fun serialized(action: suspend () -> Unit) {
        try {
            mutex.withLock { action() }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) {
            problem.value = "Could not complete a notification operation. Check storage and Android access."
        }
    }

    private fun submit(action: suspend () -> Unit) = scope.launch(Dispatchers.IO) { serialized(action) }
    private fun enqueue(action: suspend () -> Unit) {
        consumer.start()
        if (!posts.trySend(action).isSuccess)
            problem.value = "Some notifications arrived too quickly to save. They were left in Android."
    }

    fun load() = submit { preferences.read() }
    fun editRules(update: (NotificationSettings) -> NotificationSettings) = submit {
        app.settings.edit { it.copy(notifications = update(it.notifications)) }
    }

    suspend fun configure(settings: NotificationSettings) = serialized {
        val wasEnabled = policy.settings.enabled
        if (wasEnabled != settings.enabled) {
            enabledAt = if (settings.enabled) System.currentTimeMillis() else Long.MAX_VALUE
            includedAt.clear()
        }
        policy = NotificationPolicy(settings)
        if (!settings.enabled) {
            if (wasEnabled) {
                stop()
                preferences.edit { it.copy(focusUntil = 0, pauseUntil = 0, dailyDue = 0, expireDue = 0) }
            }
        } else refresh()
    }

    fun reconnect() = submit {
        if (policy.settings.enabled && listener == null && app.hasNoticeAccess()) {
            NotificationListenerService.requestRebind(ComponentName(app, NoticeListener::class.java))
        }
    }

    fun connect(service: NoticeListener) {
        connectedAt = System.currentTimeMillis()
        listener = service
        connected.value = true
        submit { if (policy.settings.enabled) refresh() }
    }

    fun disconnect(service: NoticeListener) {
        if (listener !== service) return
        listener = null
        connectedAt = Long.MAX_VALUE
        connected.value = false
        submit { if (listener == null && policy.settings.enabled) stop() }
    }

    private fun stop() {
        cancelSummaries()
        app.arrangeNotices(null)
        app.hideCatchUps()
    }

    fun capturing(service: NoticeListener, pkg: String) = listener === service &&
        app.config.value?.notifications?.enabled == true && pkg != app.packageName &&
        local.value?.excluded?.contains(pkg) != true

    fun acceptsPost(service: NoticeListener, pkg: String, posted: Long) =
        capturing(service, pkg) && posted > connectedAt && posted > enabledAt

    private fun active() = policy.settings.enabled && app.config.value?.notifications?.enabled == true &&
        listener != null && app.hasNoticeAccess() &&
        app.getSystemService(UserManager::class.java).let {
            when {
                Build.VERSION.SDK_INT >= 33 -> !it.isProfile
                Build.VERSION.SDK_INT >= 30 -> !it.isManagedProfile
                else -> true
            }
        }

    fun post(service: NoticeListener, post: PostedNotice) = enqueue {
        if (!acceptsPost(service, post.input.app, post.at) || !active()) return@enqueue
        if (post.at <= (includedAt[post.input.app] ?: 0L)) return@enqueue
        val local = preferences.read()
        if (post.input.app in local.excluded) return@enqueue
        val label = app.appLabel(post.input.app)
        val at = ZonedDateTime.now()
        val row = dao.record(post, label, policy, local, at) ?: return@enqueue
        val action = NoticeAction.valueOf(row.action)
        if (action == NoticeAction.ALLOW) return@enqueue
        val minutes = policy.settings.rules.find { it.id == row.rule }?.snoozeMinutes ?: 60
        val requested = capturing(service, row.app) && app.config.value?.notifications == policy.settings &&
            runCatching { service.act(row, action, minutes) }.getOrDefault(false)
        when {
            !requested -> dao.outcome(row.id, "No change requested · alert changed or unavailable")
            action == NoticeAction.SNOOZE -> dao.outcome(row.id, "Snooze requested · $minutes min",
                System.currentTimeMillis() + minutes * 60_000L)
            else -> dao.outcome(row.id, "Removal requested after delivery")
        }
    }

    fun removed(service: NoticeListener, key: String, at: Long) = enqueue {
        if (listener === service && policy.settings.enabled) dao.removed(key, at, System.currentTimeMillis())
    }

    suspend fun currentIntent(row: SavedNotice): PendingIntent? = withContext(Dispatchers.IO) {
        runCatching {
            if (active() && row.app !in preferences.read().excluded)
                listener?.current(row)?.notification?.contentIntent else null
        }.getOrNull()
    }

    fun change(transform: (LocalNotices) -> LocalNotices) = submit {
        val before = preferences.read()
        val after = preferences.edit(transform)
        for (pkg in before.excluded - after.excluded) includedAt[pkg] = System.currentTimeMillis()
        if (before.noAi != after.noAi || before.excluded != after.excluded || before.summary != after.summary)
            cancelSummaries()
        if (!after.notify && before.notify) app.hideCatchUps()
        if (policy.settings.enabled) refresh()
    }

    fun toggleFocus(minutes: Int? = null) = submit {
        if (active()) changeFocus(minutes, null)
    }

    suspend fun setFocus(minutes: Int?): Boolean = withContext(Dispatchers.IO) {
        mutex.withLock {
            if (!active()) return@withLock false
            changeFocus(minutes, minutes != null)
            true
        }
    }

    private suspend fun changeFocus(minutes: Int?, enabled: Boolean?) {
        val now = System.currentTimeMillis()
        preferences.edit {
            val duration = (minutes ?: it.focusMinutes).coerceIn(1, 1440)
            it.copy(focusUntil = if (enabled ?: (it.focusUntil <= now)) now + duration * 60_000L else 0,
                pauseUntil = 0, focusMinutes = duration)
        }
        refresh()
    }

    suspend fun tick(resetClock: Boolean = false) = serialized { refresh(resetClock) }

    private suspend fun refresh(resetClock: Boolean = false) {
        if (!active()) { stop(); return }
        val settings = policy.settings
        val at = ZonedDateTime.now()
        lastRefresh.value = at.toInstant().toEpochMilli()
        val now = at.toInstant().toEpochMilli()
        if (resetClock) {
            // A manual clock rollback must not prevent future posts from being saved.
            if (connectedAt > now) connectedAt = now
            if (enabledAt > now) enabledAt = now
            includedAt.entries.forEach { if (it.value > now) it.setValue(now) }
        }
        val state = preferences.read()
        val due = state.dailyDue.takeIf { it > 0 && it <= now && state.dailyMinute == settings.dailyMinute }
        if (state.retentionDays != null && (state.expireDue <= now || resetClock)) {
            val limit = at.minusDays(state.retentionDays.toLong()).toInstant().toEpochMilli()
            erase { expire(limit) }
        }
        val pending = settings.ready(dao.waitingApps(), at, state.focusUntil)
        if (settings.dailyMinute != null && due != null)
            history.collect(now, "Daily catch-up", pending, dailyThrough = due)?.let { deliver(it) }
        else if (pending.isNotEmpty())
            history.collect(now, "Quiet time catch-up", pending)?.let { deliver(it) }
        for (reminder in dao.due(now)) {
            dao.review(reminder.id, false)
            if (state.notify) app.showCatchUp(reminder)
        }
        val updated = preferences.edit {
            it.copy(
                dailyDue = settings.dailyMinute?.let { minute -> nextDaily(minute, at) } ?: 0,
                dailyMinute = settings.dailyMinute,
                focusUntil = it.focusUntil.takeIf { time -> time > now } ?: 0,
                pauseUntil = it.pauseUntil.takeIf { time -> time > now } ?: 0,
                expireDue = if (it.retentionDays == null) 0 else nextDaily(180, at),
            )
        }
        app.arrangeNotices(settings.nextEvent(at, updated, dao.nextReminder()))
    }

    private suspend fun collectCatchUp() = history.collect(System.currentTimeMillis(), "Catch-up")
        ?.also { if (active()) deliver(it, notify = false) }

    suspend fun catchUpForRoutine() = mutex.withLock { collectCatchUp()?.id }

    fun catchUp(open: (Long) -> Unit) = submit {
        val batch = collectCatchUp()
        if (batch == null) withContext(Dispatchers.Main) { app.notice("Already caught up") }
        else {
            withContext(Dispatchers.Main) { open(batch.id) }
        }
    }

    fun review(id: Long, reviewed: Boolean, later: Boolean = false) = submit {
        dao.review(id, reviewed, if (later) System.currentTimeMillis() + 3_600_000L else 0)
        app.hideCatchUps(id)
        if (policy.settings.enabled) refresh()
    }

    private suspend fun erase(block: suspend NoticeDao.() -> Unit) {
        for (id in history.remove(block)) {
            summaries.remove(id)?.cancel()
            app.hideCatchUps(id)
        }
    }

    fun remove(block: suspend NoticeDao.() -> Unit) = submit {
        erase(block)
        if (policy.settings.enabled) refresh()
    }

    fun disableSummaries() = submit {
        cancelSummaries()
        val current = preferences.read().summary
        preferences.edit { it.copy(summary = null) }
        if (current != null) app.settings.summarySources().find { it.matches(current) }
            ?.store?.allow(ProviderUse.NOTIFICATIONS, false)
    }

    fun enableSummaries(source: SummarySource, setup: SummarySetup) = submit {
        require(setup.model.isNotBlank() && source.matches(setup))
        synchronized(source.store) {
            check(source.store.endpoint == setup.endpoint)
            source.store.allow(ProviderUse.NOTIFICATIONS, true)
        }
        cancelSummaries()
        preferences.edit { it.copy(summary = setup) }
    }

    fun retry(id: Long) = submit {
        if (active()) dao.getDigest(id)?.let { summarize(it) }
    }

    private fun deliver(batch: CatchUp, notify: Boolean = true) {
        if (notify && preferences.read().notify) app.showCatchUp(batch)
        summarize(batch)
    }

    private fun cancelSummaries() {
        summaries.values.forEach { it.cancel() }
        summaries.clear()
        summarizing.value = emptySet()
    }

    private fun summarize(batch: CatchUp) {
        val state = preferences.read()
        val setup = state.summary ?: return
        if (batch.id in summaries) return
        val task = scope.launch(Dispatchers.IO, start = CoroutineStart.LAZY) {
            try {
                val source = app.settings.summarySources().find { it.matches(setup) }
                if (source == null || !source.granted) {
                    dao.summarize(batch.id, batch.revision, batch.summary, "Check provider access")
                    return@launch
                }
                val initial = source.store.changes.value
                val job = currentCoroutineContext().job
                val guard = launch { source.store.changes.first { it != initial }; job.cancel() }
                try {
                    val input = summaryInput(state.excluded + state.noAi, dao.representatives(batch.id)) { offset, size ->
                        dao.lines(batch.id, offset, size)
                    }
                    if (input.messages.isEmpty()) {
                        dao.summarize(batch.id, batch.revision, batch.summary, "No eligible notifications")
                        return@launch
                    }
                    val credential = source.store.authorized(ProviderUse.NOTIFICATIONS).copy(model = setup.model)
                    if (!active()) return@launch
                    if (setup.endpoint != credential.endpoint || !credential.ready || !source.granted) {
                        dao.summarize(batch.id, batch.revision, batch.summary, "Check provider access")
                        return@launch
                    }
                    ensureActive()
                    val result = NoticeSummary.run(NoticeSummary.request(setup, credential.token, input))
                    mutex.withLock {
                        ensureActive()
                        if (active() && source.granted && preferences.read().summary == setup) {
                            val status = if (input.truncated) "AI · partial summary of a large catch-up" else "AI summary"
                            if (dao.summarize(batch.id, batch.revision, result, status) == 1 && preferences.read().notify)
                                dao.getDigest(batch.id)?.let { app.showCatchUp(it, update = true) }
                        }
                    }
                } finally { guard.cancel() }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) {
                runCatching { dao.summarize(batch.id, batch.revision, batch.summary, "Summary unavailable · originals saved") }
            } finally {
                withContext(NonCancellable) {
                    mutex.withLock {
                        if (summaries[batch.id] == this@launch.coroutineContext.job) summaries.remove(batch.id)
                        summarizing.value = summaries.keys.toSet()
                    }
                }
            }
        }
        summaries[batch.id] = task
        summarizing.value = summaries.keys.toSet()
        task.start()
    }
}

@Suppress("DEPRECATION")
internal fun Context.appLabel(pkg: String) = runCatching {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().take(120)
}.getOrDefault(pkg)
