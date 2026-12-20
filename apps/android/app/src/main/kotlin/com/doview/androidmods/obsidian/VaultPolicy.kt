package com.doview.androidmods.obsidian

import kotlinx.serialization.json.*
import org.eclipse.jgit.diff.RawText
import org.eclipse.jgit.diff.RawTextComparator
import org.eclipse.jgit.lib.Repository
import org.eclipse.jgit.merge.ContentMergeStrategy
import org.eclipse.jgit.merge.MergeAlgorithm
import org.eclipse.jgit.merge.MergeFormatter
import java.io.ByteArrayOutputStream

internal const val PLUGIN = ".obsidian/plugins/obsidian-mods"
internal const val REPORT = "$PLUGIN/android-status.json"
private const val ATTACHMENTS = ".obsidian-mods/attachments/"
private val privatePaths = setOf("$PLUGIN/base.json", "$PLUGIN/data.json", REPORT, "$PLUGIN/device",
    ".obsidian/plugins/obsidian-git/data.json", ".obsidian/plugins/obsidian-git/obsidian_askpass.sh",
    ".obsidian/plugins/webdav-image-uploader/data.json")

internal fun privateVaultFile(path: String): Boolean {
    val name = path.lowercase()
    return name in privatePaths || name.startsWith("$PLUGIN/device/")
}

internal fun Repository.androidGitEnabled(files: Map<String, NoteBlob>): Boolean {
    val git = ".obsidian/plugins/obsidian-git"
    if ("$git/manifest.json" !in files) return false
    return runCatching {
        val list = Json.parseToJsonElement(text(files[".obsidian/community-plugins.json"]) ?: "[]").jsonArray
        "obsidian-git" in list.map { it.jsonPrimitive.content } &&
            Json.parseToJsonElement(checkNotNull(text(files["$git/manifest.json"]))).jsonObject["isDesktopOnly"] != JsonPrimitive(true)
    }.getOrDefault(true)
}

// The core Sync plugin has used both an enabled list and a map of flags.
// Unknown or unreadable settings need review before a managed vault can be written.
internal fun Repository.competingWriter(files: Map<String, NoteBlob>): Boolean {
    if (androidGitEnabled(files)) return true
    val core = files[".obsidian/core-plugins.json"] ?: return false
    return runCatching {
        when (val settings = Json.parseToJsonElement(checkNotNull(text(core)))) {
            is JsonArray -> JsonPrimitive("sync") in settings
            is JsonObject -> "sync" in settings && settings["sync"] != JsonPrimitive(false)
            else -> true
        }
    }.getOrDefault(true)
}

private val transientPaths = setOf(".obsidian/workspace.json", ".obsidian/workspace-mobile.json",
    ".obsidian/plugins/recent-files-obsidian/data.json",
    ".obsidian/plugins/remember-cursor-position/cursor-positions.json")
private val reservedName = Regex("""(?i)(^|/)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.[^/]*)?(/|$)""")

internal fun managedPath(path: String) {
    val name = path.lowercase()
    if (privateVaultFile(path) || name in transientPaths || name.startsWith(".obsidian/icons/"))
        throw VaultProblem("Device setting · $path. Keep this file local.")
    if (reservedName.containsMatchIn(path))
        throw VaultProblem("Rename $path for Windows compatibility.")
}

internal fun Repository.allowsUnion(files: Map<String, NoteBlob>): Boolean =
    text(files[".gitattributes"])?.lineSequence()?.any { it.trim().matches(Regex("""\*\.md\s+merge=union""")) } == true

internal fun bundleName(path: String): String? =
    if (path.endsWith("/data.json")) null else Regex("""^(\.obsidian/(?:plugins|themes)/[^/]+)/""").find(path)?.groupValues?.get(1)

internal fun bundleConflicts(base: Map<String, NoteBlob>, phone: Map<String, NoteBlob>,
    remote: Map<String, NoteBlob>): Set<String> {
    val paths = base.keys + phone.keys + remote.keys
    val groups = paths.mapNotNull { path -> bundleName(path)?.let { it to path } }.groupBy({ it.first }, { it.second })
    return groups.filterValues { group ->
        group.any { phone[it] != base[it] } && group.any { remote[it] != base[it] } && group.any { phone[it] != remote[it] }
    }.keys
}

private val binary = Regex("""(?i)\.(png|jpe?g|gif|webp|heic|avif|m4a|mp4|mov|webm|mp3|wav|pdf|tiff?|bmp|mkv|flac|mpg|aac|ogg|zip|7z|rar|gz|xz|bz2|tgz|docx?|pptx?|xlsx?|pages|keynote|woff2?|ttf|otf|eot|wasm|node|dll|exe|bin|apk|dmg|so|sqlite3?|db)$""")
private val sensitive = Regex("""(?i)(^|/)(\.env(\..*)?|id_(rsa|ed25519|ecdsa)|credentials(\.json)?|\.npmrc|\.netrc|\.git-credentials)$|\.(pem|pfx|key|kdbx|jks|keystore)$""")
private val generated = Regex("""(?i)(^|/)(node_modules|\.cache|__pycache__|\.trash|\.DS_Store|Thumbs\.db|\.maintenance/(local|reports)|Slides/media/previews)(/|$)|\.(pyc|swp|tmp|bak|log)$""")
private val keyName = Regex("""(?i)(api[_-]?key|private[_-]?key|access[_-]?(key|token)|refresh[_-]?token|client[_-]?secret|authorization|(app[_-]?)?password|passphrase|secret|token|auth[_-]?token|github[_-]?token|cf-access-client-secret)""")
private val secret = Regex("""(?i)-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{40,}|sk-(?:proj-)?[a-zA-Z0-9_-]{32,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-zA-Z0-9-]{20,})\b|https?://[^/\s:@]+:[^/\s@]+@""")
private val assignment = Regex("""(?im)^\s*(?:export\s+)?(?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|password|secret|client[_-]?secret|token)\s*[:=]\s*["']?(?!\s|[<$])[^\s"']{6,}""")

private val scriptSecret = Regex("""(?i)\b(?:api[_-]?key|access[_-]?token|password|secret|client[_-]?secret|token)["']?\s*[:=]\s*["'][^\s"']{12,}["']""")

private fun credentials(value: JsonElement, depth: Int = 0): Boolean = depth > 80 || when (value) {
    is JsonObject -> value.any { (key, child) ->
        keyName.matches(key) && child is JsonPrimitive && child.isString && child.content.isNotBlank() ||
            credentials(child, depth + 1)
    }
    is JsonArray -> value.any { credentials(it, depth + 1) }
    else -> false
}

internal fun trackedMedia(paths: Collection<String>) = paths.filter {
    !it.startsWith(".") && binary.containsMatchIn(it)
}.sorted()

internal fun Repository.checkUpload(path: String, blob: NoteBlob) {
    fun stop(message: String): Nothing = throw VaultProblem("$message · $path. Review the file locally.")
    managedPath(path)
    if (sensitive.containsMatchIn(path)) stop("Device setting or credential")
    if (binary.containsMatchIn(path)) stop("Binary belongs in attachment storage")
    val asset = bundleName(path) != null && Regex("""(?i)\.([cm]?js|css|map|svg|html?|txt|json)$""").containsMatchIn(path)
    if (generated.containsMatchIn(path) || !asset && Regex("""(^|/)(dist|build|target)/""").containsMatchIn(path))
        stop("Generated file")
    val limit = when {
        asset -> 8192
        !path.endsWith(".md", true) -> 128
        path.startsWith("Tasks/") -> 512
        else -> 64
    }
    val obj = open(blob.id)
    if (obj.size > limit * 1024) stop("Over $limit KiB")
    val bytes = obj.bytes
    val value = String(bytes, Charsets.UTF_8)
    if ('\u0000' in value || !value.toByteArray().contentEquals(bytes)) stop("Binary or non-UTF-8 file")
    val js = Regex("""(?i)\.[cm]?js$""").containsMatchIn(path)
    if (secret.containsMatchIn(value) || (if (js) scriptSecret else assignment).containsMatchIn(value))
        stop("Possible credential")
    if (path.endsWith(".json", true)) {
        val json = runCatching { Json.parseToJsonElement(value) }.getOrNull()
        if (json == null && path.startsWith(".obsidian")) stop("Invalid settings JSON")
        if (json != null && credentials(json)) stop("Possible credential in JSON")
    }
}

private fun properties(base: JsonElement?, left: JsonElement?, right: JsonElement?, depth: Int = 0): JsonElement? {
    require(depth < 80)
    if (left == base || left == right) return right
    if (right == base) return left
    require(base is JsonObject && left is JsonObject && right is JsonObject)
    return buildJsonObject {
        for (key in base.keys + left.keys + right.keys)
            properties(base[key], left[key], right[key], depth + 1)?.let { put(key, it) }
    }
}

private fun attachment(left: JsonObject, right: JsonObject): JsonObject? {
    fun supported(obj: JsonObject): Boolean = obj["path"]?.jsonPrimitive?.content?.isNotBlank() == true &&
        obj["sha256"]?.jsonPrimitive?.content?.matches(Regex("[0-9a-f]{64}")) == true &&
        (obj["size"]?.jsonPrimitive?.longOrNull ?: -1L) in 0L..33554432L && obj["deleted"] != JsonPrimitive(true)
    if (!supported(left) || !supported(right) || left["path"] != right["path"]) return null
    fun same(a: JsonObject, b: JsonObject) = a["sha256"] == b["sha256"] && a["size"] == b["size"]
    if (same(left, right)) return left
    if (left["version"] != JsonPrimitive(2) || right["version"] != JsonPrimitive(2)) return null
    fun child(a: JsonObject, b: JsonObject) = a["previous"]?.jsonArray?.any { same(it.jsonObject, b) } == true
    return if (child(left, right) == child(right, left)) null else if (child(left, right)) left else right
}

internal data class MergedNote(val text: String, val union: Boolean = false, val repeated: Boolean = false)

internal fun mergeNote(path: String, base: String, phone: String, server: String, union: Boolean): MergedNote? {
    if (bundleName(path) != null || path.endsWith(".mdenc", true)) return null
    if (path.endsWith(".json")) return runCatching {
        val left = Json.parseToJsonElement(phone)
        val right = Json.parseToJsonElement(server)
        val result = if (path.startsWith(ATTACHMENTS)) attachment(left.jsonObject, right.jsonObject)
            else properties(Json.parseToJsonElement(base), left, right)
        result?.let { MergedNote("$it\n") }
    }.getOrNull()
    if (!union || !path.endsWith(".md", true)) return null
    // Without a YAML parser prefer manual review for changes to any header.
    fun header(s: String) = if (!s.startsWith("---\n") && !s.startsWith("---\r\n")) ""
        else Regex("""(?ms)\A---\r?\n.*?^(---|\.\.\.)[ \t]*\r?$""").find(s)?.value
    val front = header(base) ?: return null
    if (header(phone) != front || header(server) != front) return null
    val kanban = listOf(base, phone, server).any { Regex("""(?im)^kanban-plugin:|%% kanban:settings""").containsMatchIn(it) }
    val algorithm = MergeAlgorithm()
    fun combine() = algorithm.merge(RawTextComparator.DEFAULT, RawText(base.toByteArray()),
        RawText(phone.toByteArray()), RawText(server.toByteArray()))
    var result = combine()
    val conflict = result.containsConflicts()
    if (conflict) {
        if (kanban) return null
        algorithm.contentMergeStrategy = ContentMergeStrategy.UNION
        result = combine()
    }
    if (result.containsConflicts()) return null
    val bytes = ByteArrayOutputStream()
    MergeFormatter().formatMerge(bytes, result, listOf("base", "phone", "server"), Charsets.UTF_8)
    val value = bytes.toString("UTF-8")
    if (header(value) != front) return null
    fun counts(s: String) = s.lineSequence().filter { it.isNotBlank() }.groupingBy { it.trim() }.eachCount()
    val a = counts(phone)
    val b = counts(server)
    val repeated = counts(value).any { (line, total) -> total > maxOf(a[line] ?: 0, b[line] ?: 0) }
    return MergedNote(value, conflict, repeated)
}
