package com.doview.androidmods.actions

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject

private const val ASSETS = "instant-actions-evals"

@Serializable
internal data class ActionEvalLocalCheck(
    val id: String,
    val title: String,
    val type: String,
    val expected: JsonObject,
    val actual: JsonObject,
    val passed: Boolean,
    val failures: List<String>,
    val spoken: String? = null,
    val reply: String? = null,
)

@Serializable
internal data class ActionEvalLocalReport(
    @SerialName("generated_at") val generatedAt: String? = null,
    val checks: List<ActionEvalLocalCheck>,
)

@Serializable
internal data class ActionEvalRecord(
    val id: String,
    val startedAt: String,
    val scope: String,
    val model: String,
    val cases: List<ActionEvalCase>,
    val run: ActionEvalRun,
    val finished: Boolean = false,
    val resolverSetup: String? = null,
    val imageContext: Boolean = false,
)

internal data class ActionEvalArchive(
    val suite: ActionEvalSuite,
    val local: List<Pair<String, ActionEvalLocalReport>>,
    val modelRuns: List<ActionEvalRecord>,
    val legacy: ActionEvalRun?,
    val unreadableReports: Int,
)

internal class ActionEvalStore(private val context: Context) {
    private val directory = File(context.filesDir, "instant-actions-evals")

    fun load(): ActionEvalArchive {
        val suite = fromAsset<ActionEvalSuite>("$ASSETS/cases.json")
        check(suite.schema == 1)
        var unreadable = 0
        fun <T> readReport(read: () -> T): T? = try {
            read()
        } catch (_: IOException) {
            unreadable++
            null
        } catch (_: SerializationException) {
            unreadable++
            null
        }

        val local = context.assets.list("$ASSETS/runs").orEmpty().mapNotNull { name ->
            readReport { name to fromAsset<ActionEvalLocalReport>("$ASSETS/runs/$name") }
        }
        val deviceReports = directory.listFiles().orEmpty().filter { it.extension == "json" }.mapNotNull {
            readReport { fromFile<ActionEvalRecord>(it) }
        }
        val legacyFile = File(context.filesDir, "instant-actions-eval.json")
        val legacy = readReport {
            try {
                fromFile<ActionEvalRun>(legacyFile)
            } catch (_: FileNotFoundException) {
                null
            }
        }
        return ActionEvalArchive(suite, local, deviceReports, legacy, unreadable)
    }

    fun save(report: ActionEvalRecord) {
        if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
            throw IOException("Could not create the Instant Actions run directory")
        }
        val target = AtomicFile(File(directory, "${report.id}.json"))
        val output = target.startWrite()
        try {
            output.write(actionEvalJson.encodeToString(report).encodeToByteArray())
            target.finishWrite(output)
        } catch (failure: Exception) {
            target.failWrite(output)
            throw failure
        }
    }

    private inline fun <reified T> fromAsset(path: String): T =
        context.assets.open(path).bufferedReader().use { actionEvalJson.decodeFromString(it.readText()) }

    private inline fun <reified T> fromFile(file: File): T =
        actionEvalJson.decodeFromString(AtomicFile(file).readFully().decodeToString())
}

internal fun actionEvalPendingCases(
    cases: List<ActionEvalCase>,
    reports: List<ActionEvalRecord>,
    model: String,
    resolverSetup: String? = null,
): List<ActionEvalCase> {
    val checked = reports.asSequence().filter { it.model == model && it.resolverSetup == resolverSetup }.flatMap { report ->
        val completedIds = report.run.results.filterNot { it.actual.kind == "error" }.mapTo(hashSetOf()) { it.id }
        report.cases.asSequence().filter { it.id in completedIds }
    }.toHashSet()
    return cases.filterNot { it in checked }
}
