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

internal fun validVaultFolder(name: String) =
    name.matches(Regex("[A-Za-z0-9][A-Za-z0-9 ._'-]{0,79}")) && name.last() !in ". "

internal fun cloneFailure(code: Int) = when (code) {
    20 -> "Check the repository and folder name."
    21 -> "Check Termux storage access and the configured $VAULT_ROOT folder."
    22 -> "Sync is running. Try again when it finishes."
    23 -> "That folder already exists. Choose another name or connect the existing folder."
    24 -> "Clone failed. Check the repository, network and GitHub SSH access in Termux."
    25 -> "The repository needs a commit on its default branch."
    26 -> "This repository contains symbolic links or submodules. Choose a regular notes repository."
    27 -> "Files changed during checkout. Check for incompatible filenames or another sync app, then retry."
    else -> "Could not prepare the vault. Check Git in Termux and available storage."
}
