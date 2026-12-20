package com.doview.androidmods.obsidian

import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.lib.Constants
import org.eclipse.jgit.lib.ObjectInserter
import org.junit.Test

class VaultScanTest {
    @Test fun compareScansWithSimulatedProviderLatency() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, "vault-scan-test")
        try {
            Git.init().setBare(true).setDirectory(dir).call().use { git ->
                val files = List(300) { "Synthetic note $it".toByteArray() }
                fun read(bytes: ByteArray, writer: ObjectInserter) = run {
                    SystemClock.sleep(2)
                    writer.insert(Constants.OBJ_BLOB, bytes)
                }
                val db = git.repository
                val baseline = readVaultFiles(db, files, {}, ::read)
                val start = SystemClock.elapsedRealtime()
                val sequential = db.newObjectInserter().use { writer ->
                    files.map { read(it, writer) }.also { writer.flush() }
                }
                val middle = SystemClock.elapsedRealtime()
                val parallel = readVaultFiles(db, files, {}, ::read)
                val end = SystemClock.elapsedRealtime()
                check(baseline == sequential && parallel == sequential)
                android.util.Log.i("VaultScanTest", "Serial ${middle - start} ms, parallel ${end - middle} ms")
            }
        } finally { dir.deleteRecursively() }
    }
}
