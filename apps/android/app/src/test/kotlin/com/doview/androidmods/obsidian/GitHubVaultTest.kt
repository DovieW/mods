package com.doview.androidmods.obsidian

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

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
    }
}
