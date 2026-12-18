package com.doview.androidmods.obsidian

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.webkit.MimeTypeMap
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal data class Vault(val name: String, val tree: Uri)
internal data class VaultNote(val vault: Vault, val path: String, val uri: Uri)
internal data class VaultHit(val note: VaultNote, val match: NoteMatch)
internal data class VaultSearchResult(val hits: List<VaultHit>, val incompleteVaults: Set<String>)

internal sealed interface FilingTarget {
    data class Existing(val note: VaultNote) : FilingTarget
    data class New(val vault: Vault, val name: String) : FilingTarget
}

internal class VaultWorkspace(context: Context, private val writes: Mutex, private val usedByImages: (Uri) -> Boolean) {
    internal var onFiled: (Uri) -> Unit = {}
    private val resolver = context.contentResolver
    private val prefs = context.getSharedPreferences("obsidian-vault-folders", Context.MODE_PRIVATE)
    private val vaults = MutableStateFlow(loadVaults())
    val configured = vaults.asStateFlow()

    suspend fun <T> withVaultWrites(block: () -> T): T = writes.withLock { block() }

    suspend fun connect(tree: Uri): Vault = withContext(Dispatchers.IO) {
        writes.withLock {
            require(tree.scheme == ContentResolver.SCHEME_CONTENT && tree.authority == STORAGE_PROVIDER &&
                DocumentsContract.isTreeUri(tree)) { "Choose the vault folder in Android's internal or removable storage." }
            val id = DocumentsContract.getTreeDocumentId(tree)
            val root = DocumentsContract.buildDocumentUriUsingTree(tree, id)
            val name = displayName(root)
            val vault = Vault(name, tree)
            require(vaults.value.none { it.tree != tree && it.name.equals(name, ignoreCase = true) }) {
                "Another connected vault already uses this name."
            }
            try {
                resolver.takePersistableUriPermission(tree, READ or WRITE)
            } catch (_: SecurityException) {
                resolver.takePersistableUriPermission(tree, READ)
            }
            saveVaults((vaults.value.filterNot { it.tree == tree } + vault).sortedBy { it.name.lowercase() })
            vault
        }
    }

    suspend fun disconnect(vault: Vault) = withContext(Dispatchers.IO) {
        writes.withLock {
            saveVaults(vaults.value - vault)
            val flags = (grants()[vault.tree] ?: 0) and (if (usedByImages(vault.tree)) WRITE else READ or WRITE)
            if (flags != 0) resolver.releasePersistableUriPermission(vault.tree, flags)
        }
    }

    private val savedDestinations = context.getSharedPreferences("obsidian-destinations", Context.MODE_PRIVATE)
    private val revision = MutableStateFlow(0)
    val destinationRevision = revision.asStateFlow()

    fun savedNotes(vault: Vault?, favorites: Boolean): List<VaultNote> {
        val data = savedDestinations.getString(if (favorites) "favorites" else "recent", null) ?: return emptyList()
        val entries = runCatching { org.json.JSONArray(data) }.getOrNull() ?: return emptyList()
        val available = vaults.value.filter { (vault == null || it == vault) && (grants()[it.tree] ?: 0) and READ != 0 }
        return (0 until entries.length().coerceAtMost(20)).mapNotNull { index ->
            val item = entries.optJSONObject(index) ?: return@mapNotNull null
            val connected = available.find { it.tree.toString() == item.optString("vault") } ?: return@mapNotNull null
            val path = item.optString("note").takeIf { it.endsWith(".md", true) && it.isNotBlank() } ?: return@mapNotNull null
            val id = DocumentsContract.getTreeDocumentId(connected.tree) + "/" + path
            VaultNote(connected, path, DocumentsContract.buildDocumentUriUsingTree(connected.tree, id))
        }
    }

    fun rememberNote(note: VaultNote, toggleFavorite: Boolean = false) {
        val key = if (toggleFavorite) "favorites" else "recent"
        val entries = savedNotes(null, toggleFavorite)
        val retained = entries.filterNot { it.vault == note.vault && it.path == note.path }
        val next = if (toggleFavorite && retained.size != entries.size) retained else listOf(note) + retained
        val data = org.json.JSONArray()
        next.take(20).forEach { value ->
            data.put(JSONObject().put("vault", value.vault.tree.toString()).put("note", value.path))
        }
        savedDestinations.edit().putString(key, data.toString()).apply()
        revision.value++
    }

    suspend fun search(query: String, titleOnly: Boolean = false, inVault: Vault? = null): VaultSearchResult = withContext(Dispatchers.IO) {
        val matcher = VaultQuery(query)
        if (matcher.terms.isEmpty()) return@withContext VaultSearchResult(emptyList(), emptySet())
        val available = grants()
        val hits = mutableListOf<VaultHit>()
        val incomplete = linkedSetOf<String>()
        for (vault in vaults.value) {
            if (inVault != null && vault != inVault) continue
            ensureActive()
            if ((available[vault.tree] ?: 0) and READ == 0) {
                incomplete += vault.name
                continue
            }
            val pending = ArrayDeque<Pair<Uri, String>>()
            pending.add(root(vault) to "")
            var visited = 0
            while (pending.isNotEmpty() && visited < DOCUMENT_LIMIT) {
                ensureActive()
                val (dir, prefix) = pending.removeFirst()
                try {
                    for (document in children(vault.tree, dir)) {
                        ensureActive()
                        if (++visited > DOCUMENT_LIMIT) break
                        if (document.name.startsWith('.')) continue
                        val path = prefix + document.name
                        if (document.type == Document.MIME_TYPE_DIR) {
                            pending.add(document.uri to (path + "/"))
                        } else if (document.name.endsWith(".md", ignoreCase = true)) {
                            try {
                                val text = if (titleOnly) "" else readNote(document.uri)
                                if (text.length == NOTE_LIMIT) incomplete += vault.name
                                val match = matcher.match(vault.name, path, text, titleOnly)
                                if (match != null) hits += VaultHit(VaultNote(vault, path, document.uri), match)
                            } catch (failure: Exception) {
                                if (failure is CancellationException) throw failure
                                incomplete += vault.name
                            }
                        }
                    }
                } catch (failure: Exception) {
                    if (failure is CancellationException) throw failure
                    incomplete += vault.name
                }
            }
            if (visited >= DOCUMENT_LIMIT) incomplete += vault.name
        }
        VaultSearchResult(
            hits.sortedWith(compareByDescending<VaultHit> { it.match.score }.thenBy { it.note.path }).take(50),
            incomplete,
        )
    }

    suspend fun file(draft: SharedCapture, target: FilingTarget): VaultNote = withContext(Dispatchers.IO) {
        require(draft.text.isNotBlank() || draft.attachments.isNotEmpty()) { "Add text or share an attachment first." }
        writes.withLock {
            val vault = when (target) {
                is FilingTarget.Existing -> target.note.vault
                is FilingTarget.New -> target.vault
            }
            require(vault in vaults.value && (grants()[vault.tree] ?: 0) and WRITE != 0) {
                "Reconnect this vault folder with write access."
            }
            val root = root(vault)
            val requestedName = (target as? FilingTarget.New)?.let {
                requireNotNull(newNoteName(it.name)) { "Enter a valid new note name." }
            }
            if (requestedName != null && children(vault.tree, root).any { it.name.equals(requestedName, true) }) {
                throw IOException("A note with that name already exists. Search for it to append.")
            }
            val created = mutableListOf<Uri>()
            var writingExisting = false
            try {
                val attachments = if (draft.attachments.isEmpty()) emptyList() else {
                    val folder = attachmentsFolder(vault, root)
                    val folderName = displayName(folder)
                    var bytesLeft = MAX_ATTACHMENT_BYTES
                    draft.attachments.mapIndexed { index, shared ->
                        ensureActive()
                        val mime = resolver.getType(shared) ?: draft.mimeType
                        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
                        val fallback = "Attachment " + (index + 1) + "." + extension
                        val filename = attachmentName(runCatching { displayName(shared) }.getOrDefault(fallback), fallback)
                        val output = create(folder, mime, filename).also(created::add)
                        copy(shared, output, bytesLeft) { ensureActive() }.also { bytesLeft -= it }
                        (folderName + "/" + displayName(output)) to (mime.startsWith("image/") || mime.startsWith("audio/"))
                    }
                }
                ensureActive()
                val note = when (target) {
                    is FilingTarget.Existing -> target.note
                    is FilingTarget.New -> {
                        val uri = create(root, "text/markdown", checkNotNull(requestedName)).also(created::add)
                        VaultNote(vault, displayName(uri), uri)
                    }
                }
                val block = captureMarkdown(draft.text, attachments)
                val mode = if (target is FilingTarget.Existing) "wa" else "w"
                val stream = resolver.openOutputStream(note.uri, mode) ?: throw IOException("Could not open the selected note.")
                if (target is FilingTarget.Existing) writingExisting = true
                stream.use { it.write((if (writingExisting) block else block.trimStart()).toByteArray()) }
                onFiled(vault.tree)
                note
            } catch (failure: Exception) {
                if (!writingExisting) {
                    for (uri in created.asReversed()) runCatching { DocumentsContract.deleteDocument(resolver, uri) }
                }
                if (failure is CancellationException) throw failure
                if (writingExisting) throw IOException("The write was interrupted. Check the note before retrying.", failure)
                throw failure
            }
        }
    }

    private fun loadVaults(): List<Vault> {
        val value = JSONObject(prefs.getString("folders", "{}") ?: "{}")
        return value.keys().asSequence().map { name -> Vault(name, Uri.parse(value.getString(name))) }
            .sortedBy { it.name.lowercase() }.toList()
    }

    private fun saveVaults(updated: List<Vault>) {
        val value = JSONObject()
        for (vault in updated) value.put(vault.name, vault.tree.toString())
        check(prefs.edit().putString("folders", value.toString()).commit()) { "Could not save the vault selection." }
        vaults.value = updated
    }

    private fun grants() = resolver.persistedUriPermissions.associate {
        it.uri to ((if (it.isReadPermission) READ else 0) or (if (it.isWritePermission) WRITE else 0))
    }

    private fun root(vault: Vault) =
        DocumentsContract.buildDocumentUriUsingTree(vault.tree, DocumentsContract.getTreeDocumentId(vault.tree))

    private data class Entry(val uri: Uri, val name: String, val type: String)

    private fun children(tree: Uri, directory: Uri): List<Entry> {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(directory))
        return resolver.query(uri, DOCUMENT_COLUMNS, null, null, null)?.use { cursor ->
            buildList {
                while (cursor.moveToNext() && size < DOCUMENT_LIMIT) {
                    val item = DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0))
                    add(Entry(item, cursor.getString(1), cursor.getString(2)))
                }
            }
        } ?: throw IOException("Could not read a vault folder.")
    }

    private fun readNote(uri: Uri): String =
        resolver.openInputStream(uri)?.bufferedReader()?.use { reader ->
            val output = StringBuilder()
            val buffer = CharArray(8_192)
            while (output.length < NOTE_LIMIT) {
                val count = reader.read(buffer, 0, minOf(buffer.size, NOTE_LIMIT - output.length))
                if (count < 0) break
                output.append(buffer, 0, count)
            }
            output.toString()
        } ?: throw IOException("Could not read a note.")

    private fun attachmentsFolder(vault: Vault, root: Uri): Uri {
        val existing = children(vault.tree, root).firstOrNull { it.name == ATTACHMENTS }
        if (existing == null) return create(root, Document.MIME_TYPE_DIR, ATTACHMENTS)
        check(existing.type == Document.MIME_TYPE_DIR) { "The attachment folder name is already used by a file." }
        return existing.uri
    }

    private fun displayName(uri: Uri): String =
        resolver.query(uri, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0)?.takeIf(String::isNotBlank) else null
        } ?: throw IOException("Could not read the document name.")

    private fun create(parent: Uri, type: String, name: String): Uri =
        DocumentsContract.createDocument(resolver, parent, type, name)
            ?: throw IOException("Could not create the document in the selected vault.")

    private inline fun copy(source: Uri, destination: Uri, byteBudget: Long, checkActive: () -> Unit): Long {
        val input = resolver.openInputStream(source) ?: throw IOException("The shared attachment is no longer readable.")
        return input.use {
            val output = resolver.openOutputStream(destination) ?: throw IOException("Could not open the attachment destination.")
            output.use {
                var copied = 0L
                val buffer = ByteArray(32 * 1024)
                while (true) {
                    checkActive()
                    val count = input.read(buffer)
                    if (count < 0) break
                    copied += count
                    if (copied > byteBudget) throw IOException("Attachments exceed the 100 MB limit.")
                    output.write(buffer, 0, count)
                }
                copied
            }
        }
    }

    private companion object {
        const val STORAGE_PROVIDER = "com.android.externalstorage.documents"
        const val ATTACHMENTS = "Android Mods Attachments"
        const val NOTE_LIMIT = 256_000
        const val DOCUMENT_LIMIT = 25_000
        const val MAX_ATTACHMENT_BYTES = 100_000_000L
        const val READ = Intent.FLAG_GRANT_READ_URI_PERMISSION
        const val WRITE = Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        val DOCUMENT_COLUMNS = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
    }
}

internal fun VaultNote.link(): Uri = Uri.Builder().scheme("obsidian").authority("open")
    .appendQueryParameter("vault", vault.name).appendQueryParameter("file", path).build()
