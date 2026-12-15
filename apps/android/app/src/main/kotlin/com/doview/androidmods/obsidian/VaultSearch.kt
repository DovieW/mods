package com.doview.androidmods.obsidian

import java.text.Normalizer
import java.util.Locale

private val marks = Regex("\\p{M}+")
private val separators = Regex("[^\\p{L}\\p{N}]+")
private val filler = setOf(
    "a", "an", "and", "about", "at", "do", "file", "find", "for", "from", "i", "in", "into", "it", "me", "my",
    "note", "of", "obsidian", "on", "please", "search", "that", "the", "this", "to", "vault", "where", "with",
    "wrote",
)

internal class VaultQuery(query: String) {
    val phrase = fold(query)
    val terms = phrase.split(' ').filter { it.length > 1 }.distinct().let { words ->
        words.filterNot { it in filler }.ifEmpty { words }
    }

    fun match(vault: String, path: String, text: String, titleOnly: Boolean): NoteMatch? {
        if (terms.isEmpty()) return null
        val title = fold(path.substringAfterLast('/').dropLast(3))
        val location = fold(vault + " " + path.dropLast(3))
        val body = if (titleOnly) "" else fold(text)
        val hits = terms.count { it in location || it in body }
        if (hits < (terms.size + 1) / 2) return null

        val score = hits * 8 + terms.count { it in title } * 10 +
            terms.count { it in location } * 3 +
            (if (phrase == title) 30 else 0) +
            (if (phrase in body) 8 else 0)
        if (titleOnly) return NoteMatch(score, "")
        val best = text.lineSequence().map(String::trim).filter(String::isNotEmpty).maxByOrNull { line ->
            val normalized = fold(line)
            terms.count { it in normalized } + if (phrase in normalized) 4 else 0
        }.orEmpty()
        val firstHit = terms.mapNotNull { word -> best.indexOf(word, ignoreCase = true).takeIf { it >= 0 } }
            .minOrNull() ?: 0
        val start = (firstHit - 40).coerceAtLeast(0)
        val snippet = best.drop(start).take(220).let {
            (if (start > 0) "…" else "") + it + if (start + it.length < best.length) "…" else ""
        }
        return NoteMatch(score, snippet)
    }

    private fun fold(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFD)
        .replace(marks, "").lowercase(Locale.ROOT).replace(separators, " ").trim()
}

internal data class NoteMatch(val score: Int, val snippet: String)

internal fun attachmentName(value: String, fallback: String): String {
    val clean = value.map { char ->
        if (char.isLetterOrDigit() || char in " ._()-") char else '_'
    }.joinToString("").trim('.', ' ')
    if (clean.isEmpty()) return fallback
    if (clean.length <= 110) return clean
    val extension = clean.substringAfterLast('.', "").takeIf { it.length in 1..10 }
    return if (extension != null) clean.substringBeforeLast('.').take(99) + "." + extension else clean.take(110)
}

internal fun newNoteName(value: String): String? {
    val clean = value.trim().removeSuffix(".md").trim()
    return clean.takeIf {
        it.length in 1..140 && it != "." && it != ".." && it.none { char ->
            char.isISOControl() || char in "/\\[]#^|:*?\"<>"
        } && !it.startsWith('.')
    }?.let { it + ".md" }
}

internal fun captureMarkdown(text: String, attachments: List<Pair<String, Boolean>>): String = buildString {
    append("\n\n")
    if (text.isNotBlank()) appendLine(text.trim())
    for ((path, embed) in attachments) {
        if (embed) append('!')
        append("[[")
        append(path)
        appendLine("]]")
    }
}
