package com.doview.androidmods.obsidian

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VaultSyncStatusTest {
    @Test
    fun reportsFailedAttemptWithPreviousSuccessAndConflicts() {
        val raw = "mods-vault-status-v1\nvault\tV29yayBWYXVsdA==\t12\t10\t11\tfailed:3\t2\t-1\t0\tTm90ZS5tZA==\t-\n"
        val vault = assertNotNull(parseVaultSyncReport(raw)).vaults.single()
        assertEquals("Work Vault", vault.name)
        assertEquals("failed:3", vault.result)
        assertEquals(10L, vault.success)
        assertEquals(11L, vault.fetched)
        assertEquals(-1, vault.ahead)
        assertEquals(listOf("Note.md"), vault.conflicts)
        assertTrue(vault.moreConflicts)
    }

    @Test
    fun rejectsOldOrPartialHelperOutput() {
        assertNull(parseVaultSyncReport("git status"))
        assertNull(parseVaultSyncReport("mods-vault-status-v1\nvault\tV29yaw==\t0"))
    }
}
