package com.doview.androidmods.obsidian

internal const val VAULT_ROOT = "repos/Obsidian"

internal fun githubRepository(input: String): String? {
    val value = input.trim().removeSuffix("/")
    val repo = when {
        value.startsWith("https://github.com/") -> value.removePrefix("https://github.com/")
        value.startsWith("github.com/") -> value.removePrefix("github.com/")
        value.startsWith("git@github.com:") -> value.removePrefix("git@github.com:")
        value.startsWith("ssh://git@github.com/") -> value.removePrefix("ssh://git@github.com/")
        else -> value
    }.removeSuffix(".git")
    return repo.takeIf {
        it.matches(Regex("[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}")) &&
            it.substringAfter('/') !in setOf(".", "..")
    }
}
