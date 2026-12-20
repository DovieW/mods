package com.doview.androidmods.obsidian

import org.eclipse.jgit.api.Git
import org.eclipse.jgit.lib.Repository
import org.eclipse.jgit.storage.file.FileRepositoryBuilder
import org.eclipse.jgit.transport.URIish
import java.nio.file.Files
import kotlin.test.*

class VaultPolicyTest {
    @Test fun unionRequiresOptInAndLeavesStructuredEditsForReview() {
        assertNull(mergeNote("note.md", "old", "a", "b", false))
        val union = assertNotNull(mergeNote("note.md", "old\n", "a\n", "b\n", true))
        assertTrue(union.union)
        assertEquals("a\nb\n", union.text)
        assertNull(mergeNote("note.mdenc", "old", "a", "b", true))
        assertNull(mergeNote("note.md", "---\nold: true\n---\na", "a", "b", true))
        val board = "---\nkanban-plugin: board\n---\n## Tasks\n"
        assertNull(mergeNote("board.md", board + "old", board + "one", board + "two", true))
        assertNull(mergeNote(".obsidian/plugins/demo/manifest.json", "{}", "{}", "{}", true))
        val json = assertNotNull(mergeNote("data.json", "{}", """{"a":1}""", """{"b":2}""", false))
        assertEquals("""{"a":1,"b":2}""", json.text.trim())
        assertNull(mergeNote("data.json", "{}", """{"a":1}""", """{"a":2}""", false))
    }

    @Test fun attachmentSuccessorsRequireOneKnownAncestor() {
        val path = ".obsidian-mods/attachments/item.json"
        fun ref(hash: String, parent: String) =
            """{"version":2,"path":"file.png","size":1,"sha256":"${hash.repeat(64)}","previous":[{"sha256":"${parent.repeat(64)}","size":1}]}"""
        assertNull(mergeNote(path, "{}", ref("a", "b"), ref("b", "a"), true))
        assertNull(mergeNote(path, "{}", ref("c", "a"), ref("b", "a"), true))
        assertEquals(ref("b", "a"), mergeNote(path, "{}", ref("a", "c"), ref("b", "a"), true)?.text?.trim())
    }

    @Test fun credentialsAndDeviceStateStayLocal() {
        val dir = Files.createTempDirectory("policy").toFile()
        try {
            FileRepositoryBuilder().setGitDir(dir).setBare().build().use { db ->
                db.create(true)
                val clean = db.insertText("ok")
                for (path in listOf("$PLUGIN/data.json", "$PLUGIN/device/queue.json", REPORT,
                    ".env", "scripts/node_modules/b.js", "folder/photo.png", ".git-credentials",
                    ".obsidian/workspace.json", ".obsidian/icons/cache", ".obsidian/workspace-mobile.json",
                    ".obsidian/plugins/recent-files-obsidian/data.json", "folder/CON.md", "aux/notes.md"))
                    assertFailsWith<VaultProblem> { db.checkUpload(path, clean) }
                val data = ".obsidian/plugins/example/data.json"
                assertFailsWith<VaultProblem> { db.checkUpload(data, db.insertText("""{"private":{"accessToken":"sample"}}""")) }
                assertFailsWith<VaultProblem> { db.checkUpload("big.md", db.insertText("t".repeat(65537))) }
                val tasks = db.insertText("x".repeat(512 * 1024))
                db.checkUpload("Tasks/Board.md", tasks)
                db.checkUpload("Tasks/Details/Note.MD", tasks)
                for (path in listOf("Tasks-old/A.md", "Other/Tasks/A.md", "Tasks/A.txt"))
                    assertFailsWith<VaultProblem> { db.checkUpload(path, tasks) }
                assertFailsWith<VaultProblem> { db.checkUpload("Tasks/A.md", db.insertText("x".repeat(512 * 1024 + 1))) }
                db.checkUpload(".obsidian/plugins/new/dist/main.js", db.insertText("a".repeat(140000)))
                val manifest = ".obsidian/plugins/obsidian-git/manifest.json"
                val list = ".obsidian/community-plugins.json" to db.insertText("""["obsidian-git"]""")
                assertFalse(db.androidGitEnabled(mapOf(list, manifest to db.insertText("""{"isDesktopOnly":true}"""))))
                assertTrue(db.androidGitEnabled(mapOf(list, manifest to db.insertText("{}"))))
                val core = ".obsidian/core-plugins.json"
                for (value in listOf("""["sync"]""", """{"sync":true}""", "bad"))
                    assertTrue(db.competingWriter(mapOf(core to db.insertText(value))))
                assertFalse(db.competingWriter(mapOf(core to db.insertText("""{"sync":false}"""))))
                val group = ".obsidian/plugins/test"
                val base = mapOf("$group/main.js" to clean, "$group/manifest.json" to clean)
                assertEquals(setOf(group), bundleConflicts(base, base - "$group/main.js", base - "$group/manifest.json"))
            }
        } finally { dir.deleteRecursively() }
    }

    private class MemoryNotes : NoteFolder {
        val files = mutableMapOf<String, NoteBlob>()
        override fun snapshot(db: Repository, tracked: Map<String, NoteBlob>) = files.toMap()
        override fun applyChange(db: Repository, path: String, before: NoteBlob?, after: NoteBlob?) {
            assertEquals(files[path], before)
            if (after == null) files.remove(path) else files[path] = after
        }
    }

    @Test fun privateRepositoriesMergeSaveOriginalsAndRejectUnsafeUploads() {
        val root = Files.createTempDirectory("policy-sync").toFile()
        try {
            val origin = root.resolve("origin")
            val remote = root.resolve("shared.git")
            Git.init().setDirectory(origin).setInitialBranch("main").call().use { git ->
                origin.resolve("note.md").writeText("initial\n")
                git.add().addFilepattern(".").call()
                git.commit().setSign(false).setMessage("init").setAuthor("Test", "test@example.invalid")
                    .setCommitter("Test", "test@example.invalid").call()
                Git.cloneRepository().setBare(true).setURI(origin.toURI().toString()).setDirectory(remote).call().close()
            }
            fun engine(name: String) = VaultGit(root.resolve(name), URIish(remote.toURI().toString()))
            val a = engine("a")
            val b = engine("b")
            val phone = MemoryNotes()
            val other = MemoryNotes()
            a.sync(phone)
            a.read { db ->
                phone.files["$PLUGIN/manifest.json"] = db.insertText("{}")
                phone.files[".gitattributes"] = db.insertText("*.md merge=union\n")
            }
            a.sync(phone)
            b.sync(other)
            a.read { phone.files["note.md"] = it.insertText("idea\n") }
            b.read { other.files["note.md"] = it.insertText("phone\n") }
            a.sync(phone)
            b.sync(other, preview = {
                assertEquals(setOf("note.md"), it.autoMerge)
                assertTrue(it.unresolved(emptyMap()).isEmpty())
            })
            assertTrue(b.sync(other).contains("merged"))
            a.sync(phone)
            assertEquals(phone.files, other.files)
            a.read { db ->
                repeat(12) { phone.files["folder/$it.md"] = db.insertText("file $it") }
            }
            a.sync(phone)
            b.sync(other)
            phone.files.keys.removeAll { it.startsWith("folder/") }
            a.sync(phone, preview = { assertNull(it.guard); assertEquals(12, it.changes.size) })
            a.sync(phone)
            b.sync(other, preview = { assertNull(it.guard); assertEquals(12, it.changes.size) })
            b.sync(other)
            assertEquals(phone.files, other.files)
            assertTrue(other.files.keys.none { it.startsWith("folder/") })
            b.read { db ->
                assertEquals("phone\nidea\n", db.text(other.files["note.md"]))
                val versions = db.revisions("note.md")
                assertEquals(other.files["note.md"], versions.first().blob)
                assertTrue(versions.any { db.text(it.blob) == "phone\n" })
                other.files["unexpected.jpg"] = db.insertText("binary")
            }
            assertFailsWith<VaultProblem> { b.sync(other) }
            a.sync(phone)
            assertFalse("unexpected.jpg" in phone.files)
            other.files.remove("unexpected.jpg")
            b.read { other.files[".obsidian/core-plugins.json"] = it.insertText("""{"sync":true}""") }
            assertFailsWith<VaultProblem> { b.sync(other) }
            a.sync(phone)
            assertFalse(".obsidian/core-plugins.json" in phone.files)
        } finally { root.deleteRecursively() }
    }
}
