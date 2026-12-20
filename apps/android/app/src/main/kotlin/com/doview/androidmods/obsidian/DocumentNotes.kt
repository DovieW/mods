package com.doview.androidmods.obsidian

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.webkit.MimeTypeMap
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.eclipse.jgit.ignore.IgnoreNode
import org.eclipse.jgit.lib.Constants
import org.eclipse.jgit.lib.ObjectId
import org.eclipse.jgit.lib.ObjectInserter
import org.eclipse.jgit.lib.Repository

internal class DocumentNotes(
    private val resolver: ContentResolver,
    private val tree: Uri,
    private val active: () -> Unit,
) : NoteFolder {
    var plugin = false
        private set
    private var managed: List<String>? = null
    private var reporting = false
    private val root = DocumentsContract.getTreeDocumentId(tree)
    private val directories = mutableSetOf("")
    private val columns = arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_DOCUMENT_ID,
        Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)

    init {
        require(tree.scheme == "content" && tree.authority == "com.android.externalstorage.documents")
        require(root.substringAfter(':').isNotBlank())
    }

    private fun id(path: String) = if (path.isEmpty()) root else "$root/$path"
    private fun uri(path: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id(path))

    private data class Entry(val path: String, val directory: Boolean, val size: Long)

    private fun list(parent: String): List<Entry> {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id(parent))
        return checkNotNull(resolver.query(children, columns, null, null, null)).use { cursor ->
            check(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING))
            check(!cursor.extras.containsKey(DocumentsContract.EXTRA_ERROR))
            buildList {
                while (cursor.moveToNext()) {
                    val name = cursor.getString(0)
                    val path = if (parent.isEmpty()) name else "$parent/$name"
                    if (name.equals(".git", true)) throw VaultProblem("This folder already uses Git. Pick a new empty folder so the existing sync stays separate.")
                    check('/' !in name && cursor.getString(1) == id(path))
                    checkNotePath(path)
                    val directory = cursor.getString(2) == Document.MIME_TYPE_DIR
                    check(directory || !cursor.isNull(3))
                    add(Entry(path, directory, cursor.getLong(3)))
                }
            }
        }
    }

    fun ensureEmpty() {
        if (list("").isNotEmpty()) throw VaultProblem("Choose an empty vault folder. Existing notes will stay untouched.")
    }

    private fun read(path: String, size: Long, writer: ObjectInserter): ObjectId {
        if (size !in 0..100_000_000L) throw VaultProblem("A file is too large to sync with GitHub.")
        return checkNotNull(resolver.openInputStream(uri(path))).use {
            val oid = if (writer is ObjectInserter.Formatter) writer.idFor(Constants.OBJ_BLOB, size, it)
                else writer.insert(Constants.OBJ_BLOB, size, it)
            check(it.read() == -1)
            oid
        }
    }

    override fun snapshot(db: Repository, tracked: Map<String, NoteBlob>): Map<String, NoteBlob> {
        val notes = mutableMapOf<String, NoteBlob>()
        val trackedDirs = mutableSetOf<String>()
        tracked.keys.forEach { path ->
            path.indices.filter { path[it] == '/' }.forEach { trackedDirs.add(path.take(it)) }
        }
        val ignores = mutableListOf<Pair<String, IgnoreNode>>()
        val files = mutableListOf<Entry>()
        fun scan(parent: String, excluded: Boolean) {
            active()
            val entries = list(parent)
            val prefix = if (parent.isEmpty()) "" else "$parent/"
            val rules = entries.firstOrNull { it.path == prefix + ".gitignore" && !it.directory }
            if (rules != null) {
                val node = IgnoreNode()
                checkNotNull(resolver.openInputStream(uri(rules.path))).use { node.parse(it) }
                ignores.add(prefix to node)
            }
            for (item in entries) {
                active()
                val path = item.path
                if (privateVaultFile(path)) continue
                val ignored = excluded || path == ".trash" || ignores.asReversed().firstNotNullOfOrNull { (dir, node) ->
                    node.checkIgnored("/" + path.removePrefix(dir), item.directory)
                } == true
                if (item.directory) {
                    directories.add(path)
                    if (!ignored || path in trackedDirs) scan(path, ignored)
                } else if (!ignored || path in tracked) {
                    files.add(item)
                }
            }
            if (rules != null) ignores.removeAt(ignores.lastIndex)
        }
        scan("", false)
        val blobs = readVaultFiles(db, files, active) { file, writer -> read(file.path, file.size, writer) }
        files.forEachIndexed { index, file ->
            notes[file.path] = NoteBlob(blobs[index], tracked[file.path]?.executable == true)
        }
        plugin = db.androidGitEnabled(notes)
        track(db, tracked)
        return notes
    }

    override fun track(db: Repository, files: Map<String, NoteBlob>) {
        managed = trackedMedia(files.keys)
        reporting = "$PLUGIN/manifest.json" in files &&
            db.text(files[".gitignore"])?.lineSequence()?.any { it.trim() == "/$REPORT" } == true
    }

    // Publish local status only where the installed plugin and ignore rule both opt in.
    // Never let a transient report failure turn a completed Git transaction into a retry.
    fun report(state: String, lastSuccess: Long) {
        if (!reporting || PLUGIN !in directories) return
        active()
        runCatching {
            val entry = list(PLUGIN).singleOrNull { it.path == REPORT }
            if (entry == null) create(REPORT, "application/json")
            else if (entry.directory) return
            val json = buildJsonObject {
                put("version", 1)
                put("time", System.currentTimeMillis())
                put("state", state)
                put("success", lastSuccess)
                putJsonArray("managed") { managed.orEmpty().forEach { add(it) } }
            }
            checkNotNull(resolver.openOutputStream(uri(REPORT), "wt")).bufferedWriter().use { it.write(json.toString()) }
        }
    }

    private fun create(path: String, type: String) {
        val parent = path.substringBeforeLast('/', "")
        val created = DocumentsContract.createDocument(resolver, uri(parent), type, path.substringAfterLast('/'))
        if (created == null || DocumentsContract.getDocumentId(created) != id(path)) {
            if (created != null) DocumentsContract.deleteDocument(resolver, created)
            throw VaultProblem("A name already exists or Android renamed a file. Check $path and retry.")
        }
    }

    override fun applyChange(db: Repository, path: String, before: NoteBlob?, after: NoteBlob?) {
        checkNotePath(path)
        require(!privateVaultFile(path))
        if (before != null) {
            val old = db.open(before.id)
            val current = ObjectInserter.Formatter().use { read(path, old.size, it) }
            if (current != before.id) throw VaultProblem("Changed during sync. Check $path and retry.")
        } else {
            var prefix = ""
            for (part in path.split('/').dropLast(1)) {
                prefix = if (prefix.isEmpty()) part else "$prefix/$part"
                if (directories.add(prefix)) create(prefix, Document.MIME_TYPE_DIR)
            }
            create(path, MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substringAfterLast('.', "").lowercase())
                ?: "application/octet-stream")
        }
        if (after == null) {
            check(before != null && DocumentsContract.deleteDocument(resolver, uri(path)))
            return
        }
        fun write(blob: NoteBlob) {
            val data = db.open(blob.id)
            checkNotNull(resolver.openOutputStream(uri(path), "wt")).use { data.copyTo(it) }
        }
        try {
            write(after)
        } catch (failure: Exception) {
            runCatching {
                if (before != null) write(before) else DocumentsContract.deleteDocument(resolver, uri(path))
            }
            throw failure
        }
    }
}

// Overlap provider calls, but keep directory traversal, merge decisions and phone writes ordered.
// A worker owns its inserter. Join every worker before the caller can close the repository.
internal fun <T> readVaultFiles(db: Repository, files: List<T>, active: () -> Unit,
    readFile: (T, ObjectInserter) -> ObjectId): List<ObjectId> = runBlocking {
    val cursor = AtomicInteger()
    val ids = arrayOfNulls<ObjectId>(files.size)
    List(minOf(3, files.size)) {
        async(Dispatchers.IO) {
            db.newObjectInserter().use { writer ->
                while (true) {
                    val index = cursor.getAndIncrement()
                    if (index >= files.size) break
                    ensureActive()
                    active()
                    ids[index] = readFile(files[index], writer)
                }
                writer.flush()
            }
        }
    }.awaitAll()
    ids.requireNoNulls().asList()
}
