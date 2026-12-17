package com.doview.androidmods.obsidian

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GitHubVaultTest {
    @Test fun acceptsGitHubLinksAndShorthand() {
        for (input in listOf("team/notes", "github.com/team/notes", " https://github.com/team/notes/ ", "git@github.com:team/notes.git",
            "ssh://git@github.com/team/notes.git")) {
            assertEquals("team/notes", githubRepository(input))
        }
    }

    @Test fun rejectsOtherHostsCredentialsAndShellSyntax() {
        for (input in listOf("https://key@github.com/team/notes", "git@other:team/notes", "team/..",
            "team/notes?key=x", "https://github.com/team/notes/tree/main", "team/notes;ls", "-o/team")) {
            assertNull(githubRepository(input))
        }
        for (name in listOf("", " ", ".", "../other", "--skip-pause", ".hidden", "test\n", "x.", "x ", "a".repeat(81))) {
            assertFalse(validVaultFolder(name))
        }
        assertTrue(validVaultFolder("Test's Notes"))
    }
}
