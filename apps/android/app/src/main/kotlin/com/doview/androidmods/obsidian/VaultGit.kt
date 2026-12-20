package com.doview.androidmods.obsidian

import java.io.File
import org.eclipse.jgit.dircache.DirCache
import org.eclipse.jgit.dircache.DirCacheEntry
import org.eclipse.jgit.lib.*
import org.eclipse.jgit.revwalk.RevWalk
import org.eclipse.jgit.storage.file.FileRepositoryBuilder
import org.eclipse.jgit.transport.*
import org.eclipse.jgit.treewalk.TreeWalk

internal class VaultProblem(val detail: String) : Exception(detail)
internal data class NoteBlob(val id: ObjectId, val executable: Boolean = false)

internal fun checkNotePath(path: String) {
    if (path.split('/').any { part ->
            part.isBlank() || part == "." || part == ".." || part.equals(".git", true) ||
                part.endsWith('.') || part.endsWith(' ') || part.any { it.isISOControl() || it in "\\:*?\"<>|" }
        }) throw VaultProblem("This vault contains an unsupported Android path. No files were synced.")
}

internal interface NoteFolder {
    fun track(db: Repository, files: Map<String, NoteBlob>) {}
    fun snapshot(db: Repository, tracked: Map<String, NoteBlob>): Map<String, NoteBlob>
    fun applyChange(db: Repository, path: String, before: NoteBlob?, after: NoteBlob?)
}

internal class VaultGit(private val directory: File, private val remote: URIish,
    private val sessions: SshSessionFactory = VaultSsh,
    private val reviewDeletions: Boolean = false,
) {
    private fun transport(repo: Repository) = Transport.open(repo, remote).apply {
        if (this is SshTransport) sshSessionFactory = sessions
        timeout = 90
        tagOpt = TagOpt.NO_TAGS
        isCheckFetchedObjects = true
    }

    private fun branch(repo: Repository): String {
        val saved = repo.config.getString("vault", null, "branch")
        if (saved != null) return saved
        val name = transport(repo).use { t ->
            t.openFetch().use { connection ->
                val head = connection.getRef(Constants.HEAD) ?: throw VaultProblem("Add a first commit on GitHub and try again.")
                if (head.isSymbolic) head.target.name else connection.refs.singleOrNull {
                    it.name.startsWith(Constants.R_HEADS) && it.objectId == head.objectId
                }?.name
            }
        } ?: throw VaultProblem("GitHub did not identify a unique default branch.")
        require(name.startsWith(Constants.R_HEADS) && Repository.isValidRefName(name))
        repo.config.setString("vault", null, "branch", name)
        repo.config.save()
        return name
    }

    private fun tree(repo: Repository, commit: ObjectId?, historical: Boolean = false): Map<String, NoteBlob> {
        if (commit == null) return emptyMap()
        return TreeWalk(repo).use { walk ->
            walk.addTree(RevWalk(repo).use { it.parseCommit(commit).tree })
            walk.isRecursive = true
            buildMap {
                while (walk.next()) {
                    val path = walk.pathString
                    checkNotePath(path)
                    if (privateVaultFile(path)) {
                        // Older versions synced plugin settings. Never restore them from the
                        // merge base, but still require a clean incoming tree before writing.
                        if (historical) continue
                        throw VaultProblem("Sync paused. On a computer, stop tracking $path in Git, keep the local copy and push the change. Then retry.")
                    }
                    val mode = walk.getFileMode(0)
                    if (mode != FileMode.REGULAR_FILE && mode != FileMode.EXECUTABLE_FILE)
                        throw VaultProblem("Vaults with symbolic links or submodules cannot sync.")
                    require(path.toByteArray().contentEquals(walk.rawPath))
                    put(path, NoteBlob(walk.getObjectId(0), mode == FileMode.EXECUTABLE_FILE))
                }
            }
        }
    }

    private fun commit(repo: Repository, parent: ObjectId, notes: Map<String, NoteBlob>): ObjectId {
        val cache = DirCache.newInCore()
        val builder = cache.builder()
        notes.forEach { (path, blob) ->
            builder.add(DirCacheEntry(path).apply {
                fileMode = if (blob.executable) FileMode.EXECUTABLE_FILE else FileMode.REGULAR_FILE
                setObjectId(blob.id)
            })
        }
        builder.finish()
        return repo.newObjectInserter().use { writer ->
            val change = CommitBuilder().apply {
                setTreeId(cache.writeTree(writer))
                setParentId(parent)
                author = PersonIdent("Android Mods", "obsidian@android-mods.invalid")
                committer = author
                message = "Sync Obsidian notes from Android"
            }
            writer.insert(change).also { writer.flush() }
        }
    }

    fun <T> read(work: (Repository) -> T): T =
        FileRepositoryBuilder().setGitDir(directory).setBare().setMustExist(true).build().use(work)

    // Compare against the applied ref. A fetched commit can still be waiting for conflict resolution.
    fun remoteChanged(): Boolean = read { repo ->
        val applied = repo.resolve("refs/mods/synced") ?: return@read true
        val name = branch(repo)
        transport(repo).use { transport ->
            transport.openFetch().use { connection ->
                val tip = connection.getRef(name) ?: throw VaultProblem("The configured GitHub branch is missing.")
                tip.objectId != applied
            }
        }
    }

    fun sync(folder: NoteFolder, active: () -> Unit = {}, resolutions: Map<String, Resolution> = emptyMap(),
        approved: String? = null, online: Boolean = true, stage: (String) -> Unit = {},
        preview: ((Review) -> Unit)? = null): String {
        FileRepositoryBuilder().setGitDir(directory).setBare().build().use { repo ->
            if (!repo.objectDatabase.exists()) repo.create(true)
            repo.config.setBoolean("fetch", null, "autoGC", false)
            val baseRef = "refs/mods/synced"
            val previous = repo.resolve(baseRef)
            val base = tree(repo, previous, historical = true)
            stage("Reading local files")
            val local = folder.snapshot(repo, base)
            active()
            stage(if (online) "Checking GitHub" else "Checking cached history")
            val branch = if (online) branch(repo) else ""
            if (!online) require(preview != null)
            val remoteId = if (!online) {
                val cached = repo.resolve("refs/mods/incoming")
                if (cached == null || previous != null && RevWalk(repo).use { it.isMergedInto(it.parseCommit(cached), it.parseCommit(previous)) })
                    checkNotNull(previous) else cached
            } else transport(repo).use { t ->
                t.fetch(NullProgressMonitor.INSTANCE, listOf(RefSpec("+$branch:refs/mods/incoming")))
                    .getAdvertisedRef(branch).objectId
            }
            if (previous != null && !RevWalk(repo).use { it.isMergedInto(it.parseCommit(previous), it.parseCommit(remoteId)) })
                throw VaultProblem("Remote history changed. Clone into a new folder to compare safely.")
            val incoming = tree(repo, remoteId)
            val managed = listOf(base, local, incoming).any { "$PLUGIN/manifest.json" in it }
            val union = managed && repo.allowsUnion(base) && repo.allowsUnion(incoming)
            val bundles = if (managed) bundleConflicts(base, local, incoming) else emptySet()
            val decisions = mutableMapOf<String, Choice>()
            val originals = mutableListOf<Change>()
            var autoMerged = 0
            var duplicates = 0
            val merged = incoming.toMutableMap()
            val transfers = mutableListOf<String>()
            val conflicts = mutableListOf<String>()
            val autoMerge = mutableSetOf<String>()
            var outgoing = 0
            val changes = mutableListOf<Change>()
            val all = base.keys + incoming.keys + local.keys
            for (path in all) {
                val here = local[path]
                val there = incoming[path]
                if (here?.id == there?.id) continue
                val group = bundleName(path)?.takeIf { it in bundles }
                val kind = when {
                    group != null -> "Conflict"
                    here == base[path] -> if (there == null) "Delete on phone" else "Download"
                    previous == null || there != base[path] -> "Conflict"
                    here == null -> "Delete on GitHub"
                    else -> "Upload"
                }
                val change = Change(path, here, there, kind)
                changes.add(change)
                when (kind) {
                    "Download", "Delete on phone" -> transfers.add(path)
                    "Conflict" -> {
                        val resolution = resolutions[path]?.takeIf { it.change == change }
                        if (resolution == null) {
                            val before = base[path]
                            if (managed && group == null && before != null &&
                                here != null && there != null && here.executable == there.executable &&
                                listOf(before, here, there).all { repo.open(it.id).size <= 128 * 1024 }) {
                                val a = repo.text(before)
                                val b = repo.text(here)
                                val c = repo.text(there)
                                val chosen = if (a != null && b != null && c != null) mergeNote(path, a, b, c, union) else null
                                if (chosen != null) {
                                    if (preview != null) {
                                        autoMerge.add(path)
                                        continue
                                    }
                                    originals.add(change)
                                    val combined = repo.insertText(chosen.text).copy(executable = here.executable)
                                    merged[path] = combined
                                    if (combined != here) transfers.add(path)
                                    if (combined != there) outgoing++
                                    autoMerged++
                                    if (chosen.repeated) duplicates++
                                    continue
                                }
                            }
                            conflicts.add(path)
                            continue
                        }
                        if (group != null && (resolution.choice !in setOf(Choice.PHONE, Choice.SERVER) ||
                                decisions.getOrPut(group) { resolution.choice } != resolution.choice))
                            throw VaultProblem("Choose a complete plugin or theme version.")
                        if (managed && (path.startsWith(".obsidian-mods/attachments/") &&
                                resolution.choice !in setOf(Choice.PHONE, Choice.SERVER) ||
                                path.endsWith(".mdenc", true) && resolution.choice == Choice.MERGE))
                            throw VaultProblem("Choose a complete version of this file.")
                        originals.add(change)
                        when (resolution.choice) {
                            Choice.SERVER -> transfers.add(path)
                            Choice.PHONE -> {
                                if (here == null) merged.remove(path) else merged[path] = here
                                outgoing++
                            }
                            Choice.BOTH -> {
                                require(here != null && there != null)
                                val copy = path.substringBeforeLast('/', "").let { if (it.isEmpty()) "" else "$it/" } +
                                    "Phone copy - " + path.substringAfterLast('/')
                                if (copy in all || copy in merged) throw VaultProblem("Rename $copy first.")
                                merged[copy] = here
                                transfers.add(copy)
                                transfers.add(path)
                                outgoing++
                            }
                            Choice.MERGE -> {
                                require(repo.text(here) != null && repo.text(there) != null)
                                merged[path] = repo.insertText(resolution.text)
                                transfers.add(path)
                                outgoing++
                            }
                        }
                    }
                    else -> {
                        if (here == null) merged.remove(path) else merged[path] = here
                        outgoing++
                    }
                }
            }
            if (resolutions.any { (path, resolution) -> resolution.change.path != path || resolution.change !in changes })
                throw VaultProblem("A file changed during review. Refresh and compare again.")
            val guard = if (reviewDeletions) deletionGuard(changes, base.size) else null
            if (preview != null) {
                preview(Review(changes, local, all.sorted(), base.keys + incoming.keys,
                    local.values.sumOf { repo.open(it.id).size }, directory.walkTopDown().filter { it.isFile }.sumOf { it.length() },
                    (folder as? DocumentNotes)?.plugin == true, guard, online, autoMerge))
                return "Review ready."
            }
            if (guard != null && guard != approved)
                throw VaultProblem("Many files would be deleted. Review pending changes first.")
            if (conflicts.isNotEmpty()) throw VaultProblem(
                "Both copies changed. Compare with GitHub before retrying. No sync performed. " +
                    conflicts.take(5).joinToString() + if (conflicts.size > 5) " and more." else "")
            if (base.isNotEmpty() && incoming.isEmpty()) throw VaultProblem("Remote vault is empty. Review GitHub before syncing.")
            if (base.isNotEmpty() && local.isEmpty()) throw VaultProblem("Folder is empty. Stopped to prevent deleting the remote vault.")
            if (managed) {
                if (repo.competingWriter(local) || repo.competingWriter(merged))
                    throw VaultProblem("Disable Obsidian Sync and any mobile Git plugin before syncing with Android Mods.")
                transfers.forEach(::managedPath)
                for ((path, blob) in merged) {
                    if (blob != incoming[path]) repo.checkUpload(path, blob)
                }
            }
            for (change in originals) {
                repo.saveOriginal(change.path, change.phone)
                repo.saveOriginal(change.path, change.server)
            }
            val names = mutableMapOf<String, String>()
            for (path in merged.keys) {
                var prefix = ""
                for (part in path.split('/')) {
                    prefix += part
                    val normalized = java.text.Normalizer.normalize(prefix, java.text.Normalizer.Form.NFC).lowercase()
                    val old = names.put(normalized, prefix)
                    if ((old != null && old != prefix) || (prefix != path && prefix in merged))
                        throw VaultProblem("Two Git paths collide on Android. Rename one before syncing.")
                    prefix += "/"
                }
            }
            val tip = if (outgoing == 0) remoteId else {
                stage("Uploading $outgoing changes")
                val next = commit(repo, remoteId, merged)
                active()
                val update = RemoteRefUpdate(repo, next.name, next, branch, false, null, remoteId)
                transport(repo).use { it.push(NullProgressMonitor.INSTANCE, listOf(update)) }
                if (update.status != RemoteRefUpdate.Status.OK)
                    throw VaultProblem("Push declined. Check write access or refresh from GitHub and retry.")
                next
            }
            for ((index, path) in transfers.withIndex()) {
                stage("Writing ${index + 1} of ${transfers.size} files")
                active()
                folder.applyChange(repo, path, local[path], merged[path])
            }
            val ref = repo.updateRef(baseRef)
            ref.setNewObjectId(tip)
            check(ref.update() in setOf(RefUpdate.Result.NEW, RefUpdate.Result.FAST_FORWARD, RefUpdate.Result.NO_CHANGE))
            folder.track(repo, merged)
            return if (outgoing + transfers.size == 0) "Up to date." else
                "Synced · ${transfers.size} downloaded · $outgoing uploaded" +
                (if (autoMerged > 0) " · $autoMerged merged with originals in file history" else "") +
                (if (duplicates > 0) " · check $duplicates possible duplicate edits" else "")
        }
    }
}
