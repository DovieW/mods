package com.doview.androidmods.obsidian

import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.lib.Constants

class VaultTriggersTest {
    @Test fun pollingLimitsAndJobIsolation() {
        assertFalse(checkDue(9999999, 0))
        assertFalse(checkDue(59999, 1))
        assertTrue(checkDue(60000, 1))
        assertEquals(15, timerValue(1, 15))
        assertEquals(0, timerValue(0, 15))
        assertEquals(5, SyncOptions().activeMinutes)
        assertEquals(60, SyncOptions().period("Reconcile"))
        val reasons = listOf("Open", "Leave", "Manual", "Interval", "Active", "Reconcile")
        assertEquals(reasons.size, reasons.map { vaultJobId("demo", it) }.distinct().size)
    }

    @Test fun returnFromRecentsAndLeavingForSettings() {
        val state = ObsidianTransitions()
        assertEquals("Open", state.change("md.obsidian"))
        assertNull(state.change("com.android.systemui"))
        assertNull(state.change(""))
        assertNull(state.change("md.obsidian"))
        assertEquals("Leave", state.change("com.doview.dictation.debug"))
        assertNull(state.change("launcher"))
        assertEquals("Open", state.change("md.obsidian"))
        val open = vaultJobId("demo", "Open")
        for (other in listOf("Leave", "Capture", "Reconnect", "Manual", "Interval"))
            assertNotEquals(open, vaultJobId("demo", other))
        assertEquals("", SyncEvent(0, "Open", "", true).durationLabel())
    }

    @Test fun readsOverlapPreserveOrderAndAbortOnFailure() {
        val dir = Files.createTempDirectory("vault-test").toFile()
        try {
            Git.init().setBare(true).setDirectory(dir).call().use { git ->
                val gate = CountDownLatch(2)
                val files = List(120) { "note ${it % 60}" }
                val ids = readVaultFiles(git.repository, files, {}) { text, writer ->
                    gate.countDown()
                    check(gate.await(5, TimeUnit.SECONDS))
                    writer.insert(Constants.OBJ_BLOB, text.toByteArray())
                }
                assertEquals(files, ids.map { git.repository.open(it).bytes.decodeToString() })
                assertFailsWith<VaultProblem> {
                    readVaultFiles(git.repository, files, {}) { _, _ -> throw VaultProblem("failed") }
                }
            }
        } finally { dir.deleteRecursively() }
    }
}
