package com.doview.androidmods.ui

import java.text.Normalizer
import java.util.Locale

internal data class EvalWordChange(val reference: String?, val output: String?)

private val wordSeparators = Regex("[^\\p{L}\\p{N}\\p{M}]+")
private const val MATCH_OR_REPLACE: Byte = 0
private const val DROP: Byte = 1
private const val ADD: Byte = 2

private fun normalizedWords(text: String): List<String> =
    Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase(Locale.ROOT)
        .split(wordSeparators).filter(String::isNotEmpty)

internal fun evalWordChanges(reference: String, output: String): List<EvalWordChange> {
    val referenceWords = normalizedWords(reference)
    val outputWords = normalizedWords(output)
    val commonSize = minOf(referenceWords.size, outputWords.size)
    var prefix = 0
    while (prefix < commonSize && referenceWords[prefix] == outputWords[prefix]) prefix++
    var suffix = 0
    while (suffix < commonSize - prefix &&
        referenceWords[referenceWords.lastIndex - suffix] == outputWords[outputWords.lastIndex - suffix]
    ) suffix++
    val expected = referenceWords.subList(prefix, referenceWords.size - suffix)
    val actual = outputWords.subList(prefix, outputWords.size - suffix)

    // Retain one byte per backtracking step. The distances need only two rows.
    val directions = Array(expected.size) { ByteArray(actual.size) }
    var previous = IntArray(actual.size + 1) { it }
    var current = IntArray(actual.size + 1)
    for (row in 1..expected.size) {
        current[0] = row
        for (column in 1..actual.size) {
            val diagonal = previous[column - 1] + if (expected[row - 1] == actual[column - 1]) 0 else 1
            val drop = previous[column] + 1
            val add = current[column - 1] + 1
            current[column] = minOf(diagonal, drop, add)
            directions[row - 1][column - 1] = when (current[column]) {
                diagonal -> MATCH_OR_REPLACE
                drop -> DROP
                else -> ADD
            }
        }
        val swap = previous
        previous = current
        current = swap
    }

    val changes = mutableListOf<EvalWordChange>()
    var row = expected.size
    var column = actual.size
    while (row > 0 || column > 0) {
        val step = when {
            row == 0 -> ADD
            column == 0 -> DROP
            else -> directions[row - 1][column - 1]
        }
        when (step) {
            DROP -> changes += EvalWordChange(expected[--row], null)
            ADD -> changes += EvalWordChange(null, actual[--column])
            else -> {
                val from = expected[--row]
                val to = actual[--column]
                if (from != to) changes += EvalWordChange(from, to)
            }
        }
    }
    return changes.asReversed()
}
