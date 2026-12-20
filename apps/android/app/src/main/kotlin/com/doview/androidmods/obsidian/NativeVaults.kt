package com.doview.androidmods.obsidian

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import com.doview.androidmods.mods
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.eclipse.jgit.transport.URIish
import org.json.JSONObject

internal data class NativeVault(val id: String, val repository: String, val tree: Uri, val time: Long,
    val automatic: Boolean = false, val needsAttention: Boolean = false,
    val options: SyncOptions = SyncOptions(), val issue: String = "", val pending: Boolean = false,
) {
    val name get() = DocumentsContract.getTreeDocumentId(tree).substringAfterLast('/').substringAfter(':')
}

internal class NativeVaults(context: Context) {
    internal val app = context.mods
    private val prefs = app.getSharedPreferences("obsidian-native-git", Context.MODE_PRIVATE)
    internal val polling = VaultPolling(this)
    val vaults = MutableStateFlow(read())
    val publicKey = MutableStateFlow<String?>(null)
    val progress = MutableStateFlow<String?>(null)
    val journal = SyncJournal(app)
    val reviews = MutableStateFlow<Map<String, Review>>(emptyMap())
    val comparison = MutableStateFlow<Comparison?>(null)
    val versions = MutableStateFlow<List<Revision>>(emptyList())
    val lastSetup = MutableStateFlow<String?>(null)
    val notice = MutableStateFlow<String?>(null)

    fun loadKey() {
        if (publicKey.value != null) return
        run("Checking device key…") {
            val identity = VaultIdentity()
            if (identity.exists()) publicKey.value = identity.publicLine()
            null
        }
    }

    private fun read() = prefs.all.map { (id, value) ->
        val entry = JSONObject(value as String)
        NativeVault(id, entry.getString("repo"), Uri.parse(entry.getString("tree")), entry.getLong("time"),
            entry.optBoolean("auto"), entry.optBoolean("attention"), SyncOptions.read(entry), entry.optString("issue"), entry.optBoolean("pending"))
    }.sortedBy { it.name.lowercase() }

    private fun save(item: NativeVault) {
        val entry = JSONObject().put("repo", item.repository).put("tree", item.tree.toString()).put("time", item.time)
            .put("auto", item.automatic).put("attention", item.needsAttention)
            .put("issue", item.issue).put("pending", item.pending)
        item.options.write(entry)
        check(prefs.edit().putString(item.id, entry.toString()).commit())
        vaults.value = read()
        refreshWidget(app)
    }

    private fun run(label: String, work: suspend () -> String?) {
        if (!progress.compareAndSet(null, label)) return
        notice.value = null
        app.appScope.launch {
            try {
                notice.value = withContext(Dispatchers.IO) {
                    check(app.config.first { it != null }?.obsidianEnabled == true)
                    work()
                }
            } catch (failure: CancellationException) {
                throw failure
            } catch (failure: Exception) {
                notice.value = failure.explanation()
            } finally { progress.value = null }
        }
    }

    fun createKey() = run("Creating SSH key…") {
        val key = VaultIdentity()
        if (!key.exists()) key.generate()
        publicKey.value = key.publicLine()
        "Copy the public key and add it as an authentication key on GitHub."
    }

    fun clone(repository: String, tree: Uri, automatic: Boolean, options: SyncOptions) = run("Preparing folder…") {
        require(githubRepository("https://github.com/$repository.git") == repository)
        if (tree.authority != "com.android.externalstorage.documents" || !DocumentsContract.isTreeUri(tree))
            throw VaultProblem("Choose an empty folder in internal storage or on an SD card.")
        val path = DocumentsContract.getTreeDocumentId(tree)
        if (path.substringAfter(':').isBlank() || vaults.value.any {
                val other = DocumentsContract.getTreeDocumentId(it.tree)
                "$path/".startsWith("$other/", true) || "$other/".startsWith("$path/", true)
            }) throw VaultProblem("Choose a new folder outside existing synced vaults.")
        // Inspect the temporary picker grant before making it persistent.
        DocumentNotes(app.contentResolver, tree) {}.ensureEmpty()
        app.obsidian.connect(tree)
        val item = NativeVault(UUID.randomUUID().toString(), repository, tree, 0, automatic, options = options)
        prefsParent.edit().putString("parent", path.substringBeforeLast('/', path.substringBefore(':') + ":")).apply()
        syncVault(item, true)
    }

    private val prefsParent = app.getSharedPreferences("obsidian-picker", Context.MODE_PRIVATE)
    fun parent() = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents",
        prefsParent.getString("parent", "primary:$VAULT_ROOT")!!)

    fun export(item: NativeVault, uri: Uri) = run("Saving diagnostics…") {
        checkNotNull(app.contentResolver.openOutputStream(uri, "wt")).bufferedWriter().use { it.write(journal.diagnostics(item)) }
        "Diagnostics saved."
    }

    fun testKey() = run("Testing GitHub SSH…") { VaultSsh.test() }

    fun sync(item: NativeVault, choices: Map<String, Resolution> = emptyMap(), approved: String? = null) =
        run("Syncing ${item.name}…") { syncVault(current(item), false, choices, approved) }

    private fun current(item: NativeVault) = vaults.value.single { it.id == item.id }
    private fun engine(item: NativeVault) = VaultGit(File(app.noBackupFilesDir, "vault-git/${UUID.fromString(item.id)}"),
        URIish("ssh://git@github.com/${item.repository}.git"), reviewDeletions = item.options.reviewDeletions)

    private suspend fun syncVault(item: NativeVault, new: Boolean,
        choices: Map<String, Resolution> = emptyMap(), approved: String? = null, reason: String = "Manual"): String {
        val started = android.os.SystemClock.elapsedRealtime()
        fun elapsed() = android.os.SystemClock.elapsedRealtime() - started
        try {
            if (reason == "Active" || reason == "Interval") {
                if (!polling.due(item, reason)) return "Already checked."
                progress.value = "${item.name} · Checking GitHub"
                polling.checked(item)
                requireAccess(item)
                if (!item.pending && !item.needsAttention && !engine(item).remoteChanged()) return "Up to date."
                currentCoroutineContext().ensureActive()
            }
            val result = perform(item, new, choices, approved)
            polling.checked(item)
            reviews.value -= item.id
            journal.record(item, reason, result, true, elapsed())
            clearAlert(app, item)
            if (item.time == 0L) {
                lastSetup.value = item.id
                updateSchedule(app.config.value?.obsidianEnabled == true)
            }
            return result
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (vaults.value.any { it.id == item.id } && app.config.value?.obsidianEnabled == true) {
                val why = e.explanation()
                save(current(item).copy(needsAttention = true, issue = why, pending = true))
                journal.record(item, reason, why, false, elapsed())
                if (item.options.alerts) alert(app, item, why)
                if (item.automatic && item.time > 0 && !online(app)) queue(item, "Reconnect", 0)
            }
            throw e
        }
    }

    private fun requireAccess(item: NativeVault) {
        if (app.obsidian.configured.value.none { it.tree == item.tree } ||
            app.contentResolver.persistedUriPermissions.none { it.uri == item.tree && it.isReadPermission && it.isWritePermission })
            throw VaultProblem("Reconnect ${item.name} with write access in Obsidian settings.")
    }

    private suspend fun perform(item: NativeVault, new: Boolean, choices: Map<String, Resolution>, approved: String?): String {
        val job = currentCoroutineContext()
        fun active() {
            job.ensureActive()
            if (app.config.value?.obsidianEnabled != true) throw VaultProblem("Obsidian is disabled.")
        }
        return app.obsidian.withVaultWrites {
            active()
            requireAccess(item)
            val folder = DocumentNotes(app.contentResolver, item.tree, ::active)
            if (new) {
                folder.ensureEmpty()
                save(item)
            }
            val result = try {
                engine(item).sync(folder, ::active, choices, approved, stage = {
                    progress.value = "${item.name} · $it"
                    if (it == "Checking GitHub") folder.report("syncing", item.time)
                })
            } catch (error: Exception) {
                if (error !is CancellationException && app.config.value?.obsidianEnabled == true)
                    folder.report(if (online(app)) "attention" else "offline", item.time)
                throw error
            }
            val now = System.currentTimeMillis()
            save(item.copy(time = now, needsAttention = false, issue = "", pending = false))
            folder.report("synced", now)
            if (folder.plugin) "Obsidian Git detected. Check for competing automatic sync."
            else if (item.time == 0L) "Ready. Open ${item.name} as a vault in Obsidian." else result
        }
    }

    fun configure(item: NativeVault, enabled: Boolean, options: SyncOptions) = run("Updating sync…") {
        val current = vaults.value.single { it.id == item.id }
        check(current.time > 0)
        save(current.copy(automatic = enabled, options = options))
        try {
            updateSchedule(app.config.value?.obsidianEnabled == true, item.id)
            if (!options.alerts) clearAlert(app, item)
        } catch (failure: Exception) {
            save(current)
            runCatching { updateSchedule(app.config.value?.obsidianEnabled == true, item.id) }
            throw failure
        }
        null
    }

    suspend fun syncForRoutine(id: String): Boolean = withContext(Dispatchers.IO) {
        if (!progress.compareAndSet(null, "Syncing vault…")) return@withContext false
        try {
            val item = vaults.value.singleOrNull { it.id == id && it.time > 0 } ?: return@withContext false
            syncVault(item, false, reason = "Manual")
            true
        } finally { progress.value = null }
    }

    suspend fun backgroundSync(id: String?, reason: String): Boolean {
        if (!progress.compareAndSet(null, "Checking vaults…")) return false
        try {
            var failures = 0
            val targets = vaults.value.filter { (id == null || it.id == id) && it.time > 0 &&
                (reason == "Manual" || it.automatic) }
            for (item in targets) {
                currentCoroutineContext().ensureActive()
                if (app.config.value?.obsidianEnabled != true) break
                try {
                    syncVault(item, false, reason = reason)
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { failures++ }
            }
            if (reason == "Manual") notice.value = if (targets.isEmpty()) "No vaults ready." else
                "Synced ${targets.size - failures} of ${targets.size} vaults."
            return true
        } finally { progress.value = null }
    }

    fun inspect(item: NativeVault, network: Boolean) = run("Checking changes…") {
        val vault = current(item)
        app.obsidian.withVaultWrites {
            val folder = DocumentNotes(app.contentResolver, vault.tree) { check(app.config.value?.obsidianEnabled == true) }
            engine(vault).sync(folder, online = network, preview = { report ->
                reviews.value += vault.id to report
                save(vault.copy(pending = report.changes.isNotEmpty()))
            })
        }
        null
    }

    fun history(item: NativeVault, path: String) = run("Reading history…") {
        versions.value = engine(current(item)).read { it.revisions(path) }
        null
    }

    fun compare(item: NativeVault, change: Change) = run("Reading versions…") {
        comparison.value = engine(current(item)).read { Comparison(change, it.text(change.phone), it.text(change.server)) }
        null
    }

    fun restore(item: NativeVault, path: String, version: Revision, expected: NoteBlob?) =
        edit(item, path, expected) { db, _ ->
            check(version in db.revisions(path))
            version.blob
        }

    fun ignore(item: NativeVault, expected: NoteBlob?) = edit(item, ".gitignore", expected) { db, old ->
        val text = if (old == null) "" else db.text(old) ?: throw VaultProblem("Edit this .gitignore manually.")
        val missing = suggestedIgnores.filterNot { it in text.lines() }
        db.insertText(text + (if (text.isEmpty() || text.endsWith('\n')) "" else "\n") +
            missing.joinToString("\n", postfix = "\n"))
    }

    private fun edit(item: NativeVault, path: String, expected: NoteBlob?,
        content: (org.eclipse.jgit.lib.Repository, NoteBlob?) -> NoteBlob) = run("Updating file…") {
        val vault = current(item)
        app.obsidian.withVaultWrites {
            val folder = DocumentNotes(app.contentResolver, vault.tree) { check(app.config.value?.obsidianEnabled == true) }
            engine(vault).read { db ->
                val before = folder.snapshot(db, expected?.let { mapOf(path to it) } ?: emptyMap())[path]
                if (before != expected) throw VaultProblem("File changed. Refresh and try again.")
                val after = content(db, before)
                db.preserve(before)
                folder.applyChange(db, path, before, after)
            }
            reviews.value -= vault.id
            save(vault.copy(pending = true))
        }
        "Updated on phone. Next sync publishes the change."
    }

    private val transitions = ObsidianTransitions()
    fun foreground(pkg: String) {
        transitions.change(pkg)?.let { trigger(it) }
    }

    fun trigger(reason: String, tree: Uri? = null) = app.appScope.launch(Dispatchers.IO) {
        if (app.config.first { it != null }?.obsidianEnabled != true) return@launch
        for (item in vaults.value.filter { it.time > 0 && (tree == null || tree == it.tree) }) {
            if (tree != null || reason == "Leave" && item.automatic && item.options.leave && !online(app)) {
                reviews.value -= item.id
                app.obsidian.withVaultWrites {
                    vaults.value.find { it.id == item.id }?.let { save(it.copy(pending = true)) }
                }
            }
            val opts = item.options
            if (item.automatic && when (reason) {
                "Open" -> opts.open
                "Leave" -> opts.leave
                "Boot" -> opts.boot
                else -> opts.capture
            }) runCatching { queue(item, reason, if (reason == "Leave" || tree != null) opts.delay else 0) }
        }
    }

    fun forget(item: NativeVault) = run("Disconnecting sync…") {
        cancelJobs(app, item)
        clearAlert(app, item)
        reviews.value -= item.id
        journal.remove(item)
        check(prefs.edit().remove(item.id).commit())
        vaults.value = read()
        refreshWidget(app)
        updateSchedule(app.config.value?.obsidianEnabled == true)
        File(app.noBackupFilesDir, "vault-git/${UUID.fromString(item.id)}").deleteRecursively()
        "Sync removed. Notes are still in ${item.name}."
    }
}
