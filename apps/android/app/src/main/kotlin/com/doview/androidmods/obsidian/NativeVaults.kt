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
) {
    val name get() = DocumentsContract.getTreeDocumentId(tree).substringAfterLast('/').substringAfter(':')
}

internal class NativeVaults(context: Context) {
    internal val app = context.mods
    private val prefs = app.getSharedPreferences("obsidian-native-git", Context.MODE_PRIVATE)
    val vaults = MutableStateFlow(read())
    val publicKey = MutableStateFlow<String?>(null)
    val progress = MutableStateFlow<String?>(null)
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
            entry.optBoolean("auto"), entry.optBoolean("attention"))
    }.sortedBy { it.name.lowercase() }

    private fun save(item: NativeVault) {
        val entry = JSONObject().put("repo", item.repository).put("tree", item.tree.toString()).put("time", item.time)
            .put("auto", item.automatic).put("attention", item.needsAttention)
        check(prefs.edit().putString(item.id, entry.toString()).commit())
        vaults.value = read()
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
            } catch (failure: VaultProblem) {
                notice.value = failure.detail
            } catch (_: SecurityException) {
                notice.value = "Folder access is missing. Reconnect the same folder in Obsidian settings."
            } catch (failure: org.eclipse.jgit.errors.TransportException) {
                val cause = generateSequence<Throwable>(failure) { it.cause }.take(10)
                    .filterIsInstance<com.jcraft.jsch.JSchException>().firstOrNull()?.message.orEmpty()
                notice.value = when {
                    cause.contains("Auth fail") -> "GitHub did not accept this key. Add the public key in GitHub SSH settings and retry."
                    cause.contains("HostKey", true) || cause.contains("host key", true) ->
                        "Could not verify GitHub’s SSH host key. Connection stopped."
                    else -> "Check the repository, account access and network. GitHub SSH needs port 22."
                }
            } catch (_: com.jcraft.jsch.JSchException) {
                notice.value = "SSH failed. Check GitHub key registration and that the network allows SSH."
            } catch (_: Exception) {
                notice.value = "Could not finish. Check folder access, available storage and the GitHub repository."
            } finally { progress.value = null }
        }
    }

    fun createKey() = run("Creating SSH key…") {
        val key = VaultIdentity()
        if (!key.exists()) key.generate()
        publicKey.value = key.publicLine()
        "Copy the public key and add it as an authentication key on GitHub."
    }

    fun clone(repository: String, tree: Uri) = run("Preparing folder…") {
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
        val item = NativeVault(UUID.randomUUID().toString(), repository, tree, 0)
        syncVault(item, true)
    }

    fun sync(item: NativeVault) = run("Syncing ${item.name}…") { syncVault(item, false) }

    private suspend fun syncVault(item: NativeVault, new: Boolean): String {
        val job = currentCoroutineContext()
        fun active() {
            job.ensureActive()
            if (app.config.value?.obsidianEnabled != true) throw VaultProblem("Obsidian is disabled.")
        }
        return app.obsidian.withVaultWrites {
            active()
            if (app.obsidian.configured.value.none { it.tree == item.tree } ||
                app.contentResolver.persistedUriPermissions.none { it.uri == item.tree && it.isReadPermission && it.isWritePermission })
                throw VaultProblem("Reconnect ${item.name} with write access in Obsidian settings.")
            val folder = DocumentNotes(app.contentResolver, item.tree, ::active)
            if (new) {
                folder.ensureEmpty()
                save(item)
            }
            val dir = File(app.noBackupFilesDir, "vault-git/${UUID.fromString(item.id)}")
            val remote = URIish("ssh://git@github.com/${item.repository}.git")
            progress.value = "Syncing ${item.name}…"
            val result = VaultGit(dir, remote).sync(folder, ::active)
            save(item.copy(time = System.currentTimeMillis(), needsAttention = false))
            if (item.time == 0L) "Ready. Open ${item.name} as a vault in Obsidian." else result
        }
    }

    fun automatic(item: NativeVault, enabled: Boolean) = run("Updating sync…") {
        val current = vaults.value.single { it.id == item.id }
        check(current.time > 0)
        save(current.copy(automatic = enabled))
        try {
            updateSchedule(app.config.value?.obsidianEnabled == true)
        } catch (failure: Exception) {
            save(current)
            throw failure
        }
        null
    }

    suspend fun backgroundSync() {
        if (!progress.compareAndSet(null, "Checking vaults…")) return
        try {
            for (item in vaults.value.filter { it.automatic && it.time > 0 }) {
                currentCoroutineContext().ensureActive()
                if (app.config.value?.obsidianEnabled != true) break
                try {
                    syncVault(item, false)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    runCatching { save(item.copy(needsAttention = true)) }
                }
            }
        } finally { progress.value = null }
    }

    fun forget(item: NativeVault) = run("Disconnecting sync…") {
        check(prefs.edit().remove(item.id).commit())
        vaults.value = read()
        updateSchedule(app.config.value?.obsidianEnabled == true)
        File(app.noBackupFilesDir, "vault-git/${UUID.fromString(item.id)}").deleteRecursively()
        "Sync removed. Notes are still in ${item.name}."
    }
}
