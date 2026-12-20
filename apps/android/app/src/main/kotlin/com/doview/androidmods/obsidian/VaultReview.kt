package com.doview.androidmods.obsidian

import org.eclipse.jgit.lib.*
import org.eclipse.jgit.revwalk.RevWalk
import org.eclipse.jgit.treewalk.TreeWalk
import java.security.MessageDigest

internal val suggestedIgnores = listOf("/.obsidian/workspace.json", "/.obsidian/workspace-mobile.json",
    "/$PLUGIN/data.json", "/$PLUGIN/base.json", "/$PLUGIN/device/", "/$REPORT",
    "/.obsidian/plugins/obsidian-git/data.json", "/conflict-files-obsidian-git.md", "/.trash/")

internal data class Change(val path: String, val phone: NoteBlob?, val server: NoteBlob?, val kind: String)
internal data class Review(val changes: List<Change>, val files: Map<String, NoteBlob>, val paths: List<String>, val tracked: Set<String>,
    val bytes: Long, val gitBytes: Long, val plugin: Boolean, val guard: String?, val online: Boolean,
    val autoMerge: Set<String>) {
    fun unresolved(choices: Map<String, Resolution>) = changes.filter {
        it.kind == "Conflict" && it.path !in autoMerge && it.path !in choices
    }
}
internal data class Revision(val id: String, val whenMs: Long, val blob: NoteBlob)
internal data class Comparison(val change: Change, val local: String?, val remote: String?)
internal enum class Choice { PHONE, SERVER, BOTH, MERGE }
internal data class Resolution(val change: Change, val choice: Choice, val text: String = "")

internal fun deletionGuard(changes: List<Change>, total: Int): String? {
    val removed = changes.filter { it.kind.startsWith("Delete") }.sortedBy { it.path }
    if (removed.size < 10 && (removed.size < 2 || removed.size * 4 < total)) return null
    val digest = MessageDigest.getInstance("SHA-256")
    removed.forEach { digest.update("${it.kind}\u0000${it.path}\u0000${it.phone?.id?.name}${it.server?.id?.name}\n".toByteArray()) }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

internal fun Repository.text(blob: NoteBlob?): String? {
    if (blob == null) return null
    val obj = open(blob.id)
    if (obj.size > 512 * 1024) return null
    val bytes = obj.bytes
    return String(bytes, Charsets.UTF_8).takeIf { '\u0000' !in it && it.toByteArray().contentEquals(bytes) }
}

internal fun Repository.insertText(text: String) = newObjectInserter().use {
    NoteBlob(it.insert(Constants.OBJ_BLOB, text.toByteArray())).also { _ -> it.flush() }
}

internal fun Repository.revisions(path: String): List<Revision> {
    checkNotePath(path)
    val tip = resolve("refs/mods/synced") ?: return emptyList()
    return RevWalk(this).use { walk ->
        walk.markStart(walk.parseCommit(tip))
        buildList {
            var last: ObjectId? = null
            for (commit in walk) {
                val blob = TreeWalk.forPath(this@revisions, path, commit.tree)?.use {
                    val mode = it.getFileMode(0)
                    if (mode == FileMode.REGULAR_FILE || mode == FileMode.EXECUTABLE_FILE)
                        NoteBlob(it.getObjectId(0), mode == FileMode.EXECUTABLE_FILE) else null
                }
                if (blob != null && blob.id != last) add(Revision(commit.name, commit.commitTime * 1000L, blob))
                last = blob?.id
            }
            for (ref in refDatabase.getRefsByPrefix(recoveryPath(path)).sortedByDescending { it.name }) {
                val timestamp = ref.name.substringAfterLast('/').substringBefore('-').toLongOrNull() ?: continue
                add(Revision("original-" + ref.name.substringAfterLast('/'), timestamp, NoteBlob(ref.objectId)))
            }
        }
    }
}

// Retain the original even when a restore or conflict resolution overwrites an uncommitted edit.
internal fun Repository.preserve(blob: NoteBlob?) {
    if (blob == null) return
    val ref = updateRef("refs/mods/recovery/${blob.id.name}")
    ref.setNewObjectId(blob.id)
    check(ref.update() in setOf(RefUpdate.Result.NEW, RefUpdate.Result.NO_CHANGE))
}

private fun recoveryPath(path: String): String {
    val key = MessageDigest.getInstance("SHA-256").digest(path.toByteArray()).joinToString("") { "%02x".format(it) }
    return "refs/mods/original/$key/"
}

internal fun Repository.saveOriginal(path: String, blob: NoteBlob?) {
    if (blob == null) return
    val prefix = recoveryPath(path)
    if (refDatabase.getRefsByPrefix(prefix).any { it.objectId == blob.id }) return
    val ref = updateRef(prefix + System.currentTimeMillis() + "-" + blob.id.name)
    ref.setNewObjectId(blob.id)
    check(ref.update() in setOf(RefUpdate.Result.NEW, RefUpdate.Result.NO_CHANGE))
}
