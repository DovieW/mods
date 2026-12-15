package com.doview.androidmods.quickactions

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.doview.androidmods.platform.Destination
import com.doview.androidmods.platform.ModsAccessibilityService

internal class QuickPhotoPasteActivity : ComponentActivity() {
    private val picker = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        val app = intent.getStringExtra("origin_app")
        val window = intent.getIntExtra("origin_window", -1)
        if (uri?.scheme != "content" || app == null || window < 0) {
            finishAndRemoveTask()
            return@registerForActivityResult
        }
        lifecycleScope.launch {
            val clip = withContext(Dispatchers.IO) {
                val directory = File(cacheDir, "mods-image-tools").apply { mkdirs() }
                directory.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 3_600_000 }
                    ?.forEach(File::delete)
                runCatching {
                    val file = File.createTempFile("quick-paste-", ".image", directory)
                    try {
                        val input = checkNotNull(contentResolver.openInputStream(uri))
                        input.use { source ->
                            file.outputStream().use { output ->
                                val buffer = ByteArray(32 * 1024)
                                var total = 0L
                                while (true) {
                                    val count = source.read(buffer)
                                    if (count == -1) break
                                    total += count
                                    require(total <= 32 * 1024 * 1024)
                                    output.write(buffer, 0, count)
                                }
                            }
                        }
                        val local = FileProvider.getUriForFile(this@QuickPhotoPasteActivity, "$packageName.media_file_provider", file)
                        ClipData("Selected image", arrayOf(contentResolver.getType(uri) ?: "image/*"), ClipData.Item(local))
                    } catch (failure: Exception) {
                        file.delete()
                        throw failure
                    }
                }.getOrNull()
            }
            if (clip != null) ModsAccessibilityService.pasteQuickImage(Destination(app, window), clip)
            else android.widget.Toast.makeText(this@QuickPhotoPasteActivity, "Couldn’t read this photo.",
                android.widget.Toast.LENGTH_SHORT).show()
            finishAndRemoveTask()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }

    companion object {
        fun open(context: Context, origin: Destination) {
            context.startActivity(Intent(context, QuickPhotoPasteActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra("origin_app", origin.packageName)
                .putExtra("origin_window", origin.windowId))
        }
    }
}
