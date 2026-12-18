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
            val first = VaultGit(File(root, "one"), uri)
            val second = VaultGit(File(root, "two"), uri)
            val a = TestNotes()
            val b = TestNotes()
            first.sync(a)
            second.sync(b)
            check(a.files["test.md"] == "one")
            a.files["test.md"] = "two"
            first.sync(a)
            b.files["other.md"] = "new"
            second.sync(b)
            check(b.files["test.md"] == "two")
            first.sync(a)
            check(a.files["other.md"] == "new")
            a.files["other.md"] = "conflict"
            b.files["other.md"] = "remote"
            second.sync(b)
            check(runCatching { first.sync(a) }.exceptionOrNull() is VaultProblem)
            check(a.files["other.md"] == "conflict")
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
