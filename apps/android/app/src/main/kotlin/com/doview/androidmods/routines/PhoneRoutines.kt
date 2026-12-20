package com.doview.androidmods.routines

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import com.doview.actions.*
import com.doview.androidmods.ModsApplication
import com.doview.androidmods.core.*
import com.doview.androidmods.remotesend.routinePublication
import dev.patrickgold.florisboard.app.FlorisAppActivity
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal fun routinesIntent(context: Context) = Intent(context, FlorisAppActivity::class.java)
    .putExtra("screen", ModId.ROUTINES.id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

@Serializable
internal data class Binding(val value: String, val label: String, val path: String = "")
@Serializable
internal data class RecentRun(val at: Long, val result: Report)
@Serializable
internal data class Local(
    val bindings: Map<String, Binding> = emptyMap(),
    val disabled: Set<String> = emptySet(),
    val tags: List<LinkedTag> = emptyList(),
    val history: List<RecentRun> = emptyList(),
    val publisher: String? = null,
    val revision: Long = 0,
    val definitions: JsonArray = JsonArray(emptyList()),
    val shortcuts: List<Routine> = emptyList(),
    val syncDevice: String? = null,
)

internal data class PhoneLibrary(val state: Local, val lib: Library, val catalog: Catalog) {
    fun plan(target: RunTarget): Plan {
        if (!target.single) {
            val routine = lib.routines.getValue(target.id)
            lib.checkInputs(target.id, target.parameters)
            return Plan(lib, routine, target.parameters)
        }
        val action = lib.actions.getValue(target.id)
        val routine = Routine(1, "single", action.title, "android", listOf(buildJsonObject {
            put("action", target.id)
            put("parameters", JsonObject(target.parameters))
        }))
        val single = Library("android", catalog, JsonArray(listOf(Json.encodeToJsonElement(routine))))
        return Plan(single, routine, emptyMap())
    }
}

internal data class Plan(val lib: Library, val routine: Routine, val inputs: Values) {
    val lines = lib.preview(routine.id)
    val dependencies = lines.mapNotNull { it.step["call"]?.jsonPrimitive?.content }.toSet() + routine.id
    val resources = buildSet {
        fun collect(parameters: Map<String, JsonElement>, types: Map<String, String>) {
            parameters.forEach { (key, value) ->
                val type = types[key]
                if (type in resourceTypes && value is JsonPrimitive) add("$type:${value.content}")
            }
        }
        collect(inputs, routine.inputs)
        for ((_, _, step) in lines) {
            val action = step["action"]?.jsonPrimitive?.content?.let(lib.actions::get)
            val child = step["call"]?.jsonPrimitive?.content?.let(lib.routines::get)
            collect(step["parameters"]?.jsonObject.orEmpty(), action?.inputs ?: child?.inputs.orEmpty())
        }
    }
    val actions = lines.mapNotNull { it.step["action"]?.jsonPrimitive?.content?.let(lib.actions::get) }
    val requirements = actions.flatMap { it.requires }.distinct()
}

internal class PhoneRoutines(private val app: ModsApplication) {
    private val prefs by lazy { app.getSharedPreferences("routines-local-v1", Context.MODE_PRIVATE) }
    private val lock = Mutex()
    private val work = Mutex()
    private val taps = mutableMapOf<String, Long>()
    val snapshot = MutableStateFlow<PhoneLibrary?>(null)
    val running = MutableStateFlow<String?>(null)
    val lastProblem = MutableStateFlow<String?>(null)
    private var job: Job? = null

    private fun resource(path: String) = requireNotNull(javaClass.classLoader?.getResourceAsStream("mods-actions/$path"))
        .bufferedReader().use { it.readText() }
    private val catalog by lazy { Json.decodeFromString<Catalog>(resource("catalog.json")) }
    private val templates by lazy {
        listOf("connect-earbuds", "focus").map { Json.parseToJsonElement(resource("examples/$it.json")) }
    }

    private fun library(local: Local): PhoneLibrary {
        val definitions = local.definitions + local.shortcuts.map { Json.encodeToJsonElement(it) }
        val ids = definitions.map { it.jsonObject.getValue("id") }
        val extras = templates.filterNot { it.jsonObject.getValue("id") in ids }
        return PhoneLibrary(local, Library("android", catalog, JsonArray(definitions + extras)), catalog)
    }

    private fun read() = prefs.getString("data", null)?.let { Json.decodeFromString<Local>(it) } ?: Local()

    suspend fun load(): PhoneLibrary = withContext(Dispatchers.IO) {
        lock.withLock { snapshot.value ?: library(read()).also { snapshot.value = it } }
    }

    suspend fun update(change: (Local) -> Local) = withContext(Dispatchers.IO) {
        lock.withLock {
            val old = snapshot.value?.state ?: read()
            val local = change(old)
            val next = if (old.definitions == local.definitions && old.shortcuts == local.shortcuts)
                snapshot.value?.copy(state = local) ?: library(local) else library(local)
            check(prefs.edit().putString("data", Json.encodeToString(local))
                .putBoolean("linked", local.tags.any { it.enabled && it.key.startsWith("uid-") }).commit())
            snapshot.value = next
            if (old.tags != local.tags) syncTagDispatch(app, app.config.value?.let { it.routinesEnabled && it.nfcActionsEnabled } == true)
        }
    }

    suspend fun inspect(encoded: String) = withContext(Dispatchers.Default) {
        val state = load().state
        verifyBundle(encoded, "android", catalog, state.publisher, state.revision)
    }

    val delivery = MutableStateFlow<String?>(null)
    private val refreshLock = Mutex()

    suspend fun fetch(device: String): Verified = withContext(Dispatchers.IO) {
        val local = load().state
        val signed = verifyBundle(app.routinePublication(device), "android", catalog, local.publisher, 0)
        require(signed.data.revision > local.revision ||
            (local.revision == signed.data.revision && local.definitions == signed.data.routines))
        signed
    }

    suspend fun refresh() {
        if (!refreshLock.tryLock()) return
        try {
            val config = app.config.filterNotNull().first()
            if (!config.routinesEnabled || !config.remoteSendEnabled) return
            val source = load().state.syncDevice ?: return
            val bundle = fetch(source)
            update { old ->
                require(old.publisher == bundle.publisher && old.syncDevice == source)
                require(bundle.data.revision > old.revision ||
                    bundle.data.revision == old.revision && old.definitions == bundle.data.routines)
                old.copy(revision = bundle.data.revision, definitions = bundle.data.routines)
            }
            delivery.value = "Up to date"
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            delivery.value = "Using the last saved routines. Check access or deliver again from Desktop Mods."
        } finally { refreshLock.unlock() }
    }

    suspend fun accept(bundle: Verified, first: Boolean = false, source: String? = null) = update { old ->
        require(old.publisher == bundle.publisher || (first && old.publisher == null))
        require(bundle.data.revision > old.revision || (source != null &&
            bundle.data.revision == old.revision && old.definitions == bundle.data.routines))
        old.copy(publisher = bundle.publisher, revision = bundle.data.revision, definitions = bundle.data.routines,
            syncDevice = source ?: old.syncDevice)
    }

    fun cancel() { job?.cancel() }

    fun unlocked() = !app.getSystemService(KeyguardManager::class.java).isKeyguardLocked

    fun decision(tag: LinkedTag?) = TagPolicy.decide(tag,
        app.config.value?.let { it.nfcActionsEnabled && it.routinesEnabled } == true,
        unlocked(), work.isLocked, taps[tag?.key]?.let { SystemClock.elapsedRealtime() - it })

    suspend fun run(
        host: Activity, target: RunTarget, tag: LinkedTag? = null, quick: Boolean = false,
        reviewed: PhoneLibrary? = null,
    ): String {
        val book = load()
        if (reviewed != null && (reviewed.lib !== book.lib || reviewed.state.bindings != book.state.bindings))
            return "setup"
        val plan = runCatching { book.plan(target) }.getOrNull() ?: return "setup"
        val source = if (tag == null) "manual" else "nfc"
        fun permitted(config: ModsConfig?, state: Local?): Boolean =
            config?.routinesEnabled == true && state != null && app.profilePrivacy.allowed() &&
                (tag == null || (config.nfcActionsEnabled && tag.enabled && tag in state.tags && tag.target == target)) &&
                (target.single || plan.dependencies.none { it in state.disabled }) &&
                plan.resources.all { it in state.bindings && state.bindings[it] == book.state.bindings[it] }
        if (tag != null) {
            val result = decision(tag)
            if (result !in setOf("run", "preview")) return result
        }
        if (!work.tryLock()) return "busy"
        val start = SystemClock.elapsedRealtime()
        val completed = mutableListOf<Entry>()
        var result = Report(target.id, "cancelled", source, completed, 0)
        try {
            val blocked = when {
                !unlocked() -> "locked"
                !book.state.bindings.keys.containsAll(plan.resources) -> "setup"
                !permitted(app.config.value, snapshot.value?.state) -> "disabled"
                else -> null
            }
            if (blocked != null) {
                result = result.copy(code = blocked)
                return blocked
            }
            if (tag != null) taps[tag.key] = start
            running.value = target.id
            val run = coroutineScope {
                job = currentCoroutineContext().job
                val observer = launch {
                    app.config.combine(snapshot) { config, value -> permitted(config, value?.state) }
                        .first { !it }
                    this@coroutineScope.cancel("Routine disabled")
                }
                try {
                    val actions = PhoneActions(host, book.state.bindings)
                    withContext(Dispatchers.IO) {
                        plan.lib.run(plan.routine.id, source, plan.inputs, onStep = { completed += it }) { spec, params ->
                            if (!unlocked() || !permitted(app.config.value, snapshot.value?.state))
                                throw ActionFailure("not-allowed")
                            actions.invoke(spec, params)
                        }
                    }
                } finally { observer.cancel() }
            }
            result = run.copy(id = target.id)
        } catch (cancel: CancellationException) {
            currentCoroutineContext().ensureActive()
        } finally {
            job = null
            running.value = null
            work.unlock()
            val log = result.copy(ms = SystemClock.elapsedRealtime() - start, source = if (quick) "quick-actions" else source)
            withContext(NonCancellable) {
                try { update { it.copy(history = (listOf(RecentRun(System.currentTimeMillis(), log)) + it.history).take(200)) } }
                catch (_: Exception) { lastProblem.value = "Could not save run history. Check device storage." }
            }
        }
        return result.code
    }
}
