package com.doview.androidmods.history

import android.content.Context
import androidx.core.content.FileProvider
import com.doview.androidmods.mods
import java.io.File
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private val eventNames = setOf(
    "Delivery started", "Editor lookup retried", "Requested editor focus", "Text write attempted",
    "Text inserted", "Insertion unavailable", "Insertion stopped", "Insertion could not be verified",
    "Clipboard fallback", "Copied to clipboard", "Auto Send", "Auto Send check", AUTO_SEND_FAILED,
    PASTE_FAILED, "Failure screenshot captured", "Paste attempted", "Image paste requested",
    "Image insertion unavailable", "Waiting for paste destination", "Paste destination confirmed",
    "Transcription failed", "Recording failed", "Empty transcript", "Canceled",
)
private val detailEvents = setOf(
    "Delivery started", "Editor lookup retried", "Text write attempted", "Insertion unavailable", "Insertion stopped",
    "Auto Send", "Auto Send check", AUTO_SEND_FAILED, "Failure screenshot captured", "Image paste requested",
)
private val outcomes = setOf("Dictated", AUTO_SEND_FAILED, "Insertion unavailable", "Transcription failed",
    "Recording failed", "Microphone failed", "Closed", "No speech", "Canceled", "Copied")
private val reportJson = Json { prettyPrint = true }

internal fun writeRunDiagnostics(
    output: OutputStream, run: DictationRunEntry, build: Long, screenshot: ByteArray?,
) {
    val report = buildJsonObject {
        put("version", 1)
        put("exportedByBuild", build)
        put("runId", run.id)
        put("startedAtMs", run.startedAt)
        put("elapsedMs", run.elapsedMs)
        put("appPackage", run.appPackage)
        put("outcome", run.outcome.takeIf { it in outcomes } ?: "Other")
        put("screenshotIncluded", screenshot != null)
        putJsonArray("events") {
            for (step in runCatching { run.steps() }.getOrDefault(emptyList())) {
                if (step.name !in eventNames) continue
                add(buildJsonObject {
                    put("atMs", step.atMs)
                    put("name", step.name)
                    if (step.name in detailEvents) put("detail", step.detail)
                })
            }
        }
    }
    ZipOutputStream(output).use { zip ->
        zip.putNextEntry(ZipEntry("run.json"))
        zip.write(reportJson.encodeToString(report).encodeToByteArray())
        zip.closeEntry()
        if (screenshot != null) {
            zip.putNextEntry(ZipEntry("failure.jpg"))
            zip.write(screenshot)
            zip.closeEntry()
        }
    }
}

internal suspend fun createRunDiagnostics(context: Context, run: DictationRunEntry, includeScreenshot: Boolean) =
    withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "run-diagnostics").apply { mkdirs() }
        val expired = System.currentTimeMillis() - TimeUnit.HOURS.toMillis(24)
        dir.listFiles().orEmpty().filter { it.lastModified() < expired }.forEach(File::delete)
        val file = File(dir, "Android-Mods-run-${UUID.randomUUID().toString().take(8)}.zip")
        val version = androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(
            context.packageManager.getPackageInfo(context.packageName, 0),
        )
        val screenshot = if (includeScreenshot && run.pasteFailed) context.mods.history.pasteScreenshot(run.id) else null
        try {
            file.outputStream().buffered().use { writeRunDiagnostics(it, run, version, screenshot) }
            FileProvider.getUriForFile(context, "${context.packageName}.media_file_provider", file)
        } catch (failure: Exception) {
            file.delete()
            throw failure
        }
    }
