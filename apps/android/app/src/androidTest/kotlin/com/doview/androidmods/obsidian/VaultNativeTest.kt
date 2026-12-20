package com.doview.androidmods.obsidian

import androidx.test.platform.app.InstrumentationRegistry
import org.eclipse.jgit.storage.file.FileRepositoryBuilder
import org.eclipse.jgit.lib.Constants
import org.junit.Test
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.transport.URIish
import org.eclipse.jgit.lib.Repository
import java.security.KeyStore
import java.io.File
import com.jcraft.jsch.JSch

class VaultNativeTest {
    @Test fun preserveAutomationSettings() {
        val options = SyncOptions(open = false, wifi = true, boot = true, minutes = 60, delay = 15)
        val json = org.json.JSONObject()
        options.write(json)
        check(SyncOptions.read(json) == options)
        val custom = options.copy(reviewDeletions = true, activeMinutes = 1, minutes = 23, fullMinutes = 77)
        custom.write(json)
        check(SyncOptions.read(json) == custom)
        val legacy = org.json.JSONObject().put("minutes", 15)
        check(SyncOptions.read(legacy).run { activeMinutes == 5 && fullMinutes == 60 })
        check(SyncOptions.read(legacy.put("minutes", 0)).run { activeMinutes == 0 && fullMinutes == 0 })
        check(SyncOptions.read(legacy.put("minutes", 30)).run { activeMinutes == 0 && fullMinutes == 30 })
        val old = SyncOptions.read(org.json.JSONObject())
        check(!old.reviewDeletions && !SyncOptions().reviewDeletions)
        check(!old.open && !old.leave && !old.boot && old.minutes == 15)
    }

    @Test fun privateObjects() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, "native-test")
        dir.deleteRecursively()
        try {
            FileRepositoryBuilder().setGitDir(dir).setBare().build().use { repo ->
                repo.create(true)
                repo.newObjectInserter().use {
                    val blob = it.insert(Constants.OBJ_BLOB, "hello".toByteArray())
                    it.flush()
                    check(String(repo.open(blob).bytes) == "hello")
                }
            }
            JSch().getSession("git", "github.com")
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun sshIdentity() {
        val alias = "temporary-test-obsidian"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        try {
            val key = VaultIdentity(alias)
            key.generate()
            check(key.publicLine().startsWith("ssh-rsa "))
            check(store.getKey(alias, null).encoded == null)
            check(key.getSignature(byteArrayOf(1), "rsa-sha2-256")!!.size > 384)
            check(key.getSignature(byteArrayOf(1), "ssh-rsa") == null)
            JSch().addIdentity(key, null)
        } finally { store.deleteEntry(alias) }
    }

    @Test fun recoverAfterDeviceSettingsAreUntracked() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val root = File(context.cacheDir, "vault-legacy-settings")
        root.deleteRecursively()
        try {
            val origin = File(root, "origin")
            val path = ".obsidian/plugins/obsidian-git/data.json"
            val notes = TestNotes()
            val client = VaultGit(File(root, "client"), URIish(origin.toURI().toString()))
            Git.init().setDirectory(origin).setInitialBranch("main").call().use { git ->
                File(origin, path).apply { parentFile!!.mkdirs() }.writeText("{}")
                File(origin, "test.md").writeText("before")
                git.add().addFilepattern(".").call()
                val old = git.commit().setMessage("legacy").setAuthor("Test", "test@example.invalid")
                    .setCommitter("Test", "test@example.invalid").call()
                val failure = runCatching { client.sync(notes) }.exceptionOrNull()
                check(failure is VaultProblem && path in failure.message.orEmpty())
                check(notes.files.isEmpty())
                client.read { db ->
                    val ref = db.updateRef("refs/mods/synced")
                    ref.setNewObjectId(old)
                    check(ref.update() == org.eclipse.jgit.lib.RefUpdate.Result.NEW)
                }
                notes.files["test.md"] = "before"
                check(runCatching { client.sync(notes) }.exceptionOrNull() is VaultProblem)
                git.rm().addFilepattern(path).call()
                File(origin, "test.md").writeText("after")
                git.add().addFilepattern(".").call()
                git.commit().setMessage("untrack").setAuthor("Test", "test@example.invalid")
                    .setCommitter("Test", "test@example.invalid").call()
                client.sync(notes)
                check(notes.files == mapOf("test.md" to "after"))
            }
        } finally { root.deleteRecursively() }
    }

    @Test fun syncBetweenVaults() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val root = File(context.cacheDir, "vault-roundtrip")
        root.deleteRecursively()
        try {
            val origin = File(root, "origin")
            Git.init().setDirectory(origin).setInitialBranch("main").call().use { git ->
                File(origin, "test.md").writeText("one")
                git.add().addFilepattern(".").call()
                git.commit().setMessage("init").setAuthor("Test", "test@example.invalid")
                    .setCommitter("Test", "test@example.invalid").call()
                Git.cloneRepository().setBare(true).setURI(origin.toURI().toString())
                    .setDirectory(File(root, "bare")).call().close()
            }
            val uri = URIish(File(root, "bare").toURI().toString())
            val first = VaultGit(File(root, "one"), uri, reviewDeletions = true)
            val second = VaultGit(File(root, "two"), uri, reviewDeletions = true)
            val a = TestNotes()
            val b = TestNotes()
            first.sync(a)
            second.sync(b)
            check(a.files["test.md"] == "one")
            check(!first.remoteChanged() && !second.remoteChanged())
            a.files["test.md"] = "two"
            first.sync(a)
            check(second.remoteChanged() && !first.remoteChanged())
            b.files["other.md"] = "new"
            second.sync(b)
            check(b.files["test.md"] == "two")
            check(!second.remoteChanged())
            first.sync(a)
            check(a.files["other.md"] == "new")
            a.files["other.md"] = "conflict"
            b.files["other.md"] = "remote"
            second.sync(b)
            check(runCatching { first.sync(a) }.exceptionOrNull() is VaultProblem)
            check(a.files["other.md"] == "conflict")
            check(first.remoteChanged()) // fetched, but not applied
            fun preview(online: Boolean = true): Review {
                lateinit var result: Review
                first.sync(a, online = online, preview = { result = it })
                return result
            }
            val review = preview()
            val conflict = review.changes.single()
            check(review.unresolved(emptyMap()) == listOf(conflict))
            check(review.unresolved(mapOf(conflict.path to Resolution(conflict, Choice.SERVER))).isEmpty())
            check(conflict.kind == "Conflict")
            val both = mapOf(conflict.path to Resolution(conflict, Choice.BOTH))
            a.files["other.md"] = "changed"
            check(runCatching { first.sync(a, resolutions = both) }.exceptionOrNull() is VaultProblem)
            a.files["other.md"] = "conflict"
            first.sync(a, resolutions = both)
            check(a.files["Phone copy - other.md"] == "conflict" && a.files["other.md"] == "remote")
            check(preview(false).changes.isEmpty())
            second.sync(b)
            check(a.files == b.files)
            a.files["other.md"] = "mine"
            b.files["other.md"] = "theirs"
            second.sync(b)
            val merge = preview().changes.single()
            first.sync(a, resolutions = mapOf(merge.path to Resolution(merge, Choice.MERGE, "combined")))
            second.sync(b)
            check(a.files["other.md"] == "combined" && b.files == a.files)
            first.read { db ->
                val versions = db.revisions("other.md")
                check(db.text(versions.first().blob) == "combined")
                check(versions.any { db.text(it.blob) == "theirs" })
            }
            a.files.remove("test.md")
            a.files.remove("other.md")
            check(runCatching { first.sync(a) }.exceptionOrNull() is VaultProblem)
            val guard = checkNotNull(preview().guard)
            check(runCatching { first.sync(a, approved = "wrong") }.exceptionOrNull() is VaultProblem)
            first.sync(a, approved = guard)
            check(runCatching { second.sync(b) }.exceptionOrNull() is VaultProblem)
            lateinit var pending: Review
            second.sync(b, preview = { pending = it })
            check(pending.guard != guard)
            second.sync(b, approved = checkNotNull(pending.guard))
            check(a.files == b.files && b.files.size == 1)
        } finally { root.deleteRecursively() }
    }

    private class TestNotes : NoteFolder {
        val files = mutableMapOf<String, String>()
        override fun snapshot(db: Repository, tracked: Map<String, NoteBlob>) = db.newObjectInserter().use { writer ->
            files.mapValues { NoteBlob(writer.insert(Constants.OBJ_BLOB, it.value.toByteArray())) }.also { writer.flush() }
        }
        override fun applyChange(db: Repository, path: String, before: NoteBlob?, after: NoteBlob?) {
            if (after == null) files.remove(path) else files[path] = String(db.open(after.id).bytes)
        }
    }
}
