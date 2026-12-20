package com.doview.actions

import java.io.File
import kotlinx.serialization.json.*
import kotlinx.coroutines.*
import kotlin.test.*

class ActionLibraryTest {
    private val root = File(System.getProperty("mods.actions"))
    private val fixture = Json.parseToJsonElement(root.resolve("tests/contract.json").readText()).jsonObject
    private val program = fixture.getValue("program").jsonArray
    private val catalog = Json.decodeFromString<Catalog>(root.resolve("catalog.json").readText())
    private fun replace(steps: JsonArray) = JsonArray(listOf(JsonObject(program.first().jsonObject + ("steps" to steps)), program.last()))

    @Test fun examples() {
        root.resolve("examples").listFiles()!!.filter { it.extension == "json" }.forEach {
            val r = Json.parseToJsonElement(it.readText()).jsonObject
            Library(r.getValue("platform").jsonPrimitive.content, catalog, JsonArray(listOf(r)))
        }
        assertNotNull(javaClass.getResourceAsStream("/mods-actions/catalog.json")).close()
    }

    @Test fun rejection() {
        for (steps in fixture.getValue("reject").jsonArray) assertFails(steps.toString()) {
            Library("android", catalog, replace(steps.jsonArray))
        }
        assertFails { Library("android", catalog, JsonArray(program + program)) }
        assertFails { Library("android", catalog, replace(JsonArray(List(100) {
            Json.parseToJsonElement("""{"call":"volume","parameters":{"value":20}}""")
        }))) }
    }

    @Test fun branches() = runBlocking {
        for (connected in listOf(true, false)) {
            val seen = mutableListOf<Pair<String, Values>>()
            val report = Library("android", catalog, program).run("listen") { spec, args ->
                seen += spec.id to args
                if (spec.id == "bluetooth.inspect") mapOf("connected" to JsonPrimitive(connected)) else emptyMap()
            }
            assertEquals("ok", report.code)
            assertFalse(report.toString().contains("buds"))
            if (connected) assertEquals("audio.set-volume" to mapOf("percent" to JsonPrimitive(42)), seen[1])
            else assertEquals("bluetooth.ensure-enabled" to emptyMap<String, JsonPrimitive>(), seen[1])
        }
    }

    @Test fun recovery() = runBlocking {
        for ((key, expected) in mapOf("recover" to "partial", "unavailable" to "missing-result")) {
            val book = Library("android", catalog, replace(fixture.getValue(key).jsonArray))
            val report = book.run("listen") { action, _ ->
                if (action.id == "bluetooth.inspect") throw ActionFailure("no-device")
                emptyMap()
            }
            assertEquals(expected, report.code)
            assertEquals(if (key == "recover") listOf("no-device", "ok") else listOf("no-device"), report.steps.map { it.code })
            assertEquals("not-allowed", book.run("listen", "remote") { _, _ -> fail() }.code)
        }
        val invalid = Library("android", catalog, program).run("listen") { _, _ ->
            mapOf("connected" to JsonPrimitive(1))
        }
        assertEquals("invalid-result", invalid.code)
    }

    @Test fun outcomes() = runBlocking {
        fun sample(key: String, value: JsonPrimitive): Library {
            val first = program.first().jsonObject.getValue("steps").jsonArray.first().jsonObject
            return Library("android", catalog, replace(JsonArray(listOf(JsonObject(first + (key to value))))))
        }
        assertEquals("timeout", sample("timeoutMs", JsonPrimitive(100)).run("listen") { _, _ -> delay(500); emptyMap() }.code)
        assertEquals("partial", sample("onError", JsonPrimitive("continue")).run("listen") { _, _ -> error("private") }.code)
        var i = 0
        val report = sample("retries", JsonPrimitive(1)).run("listen") { _, _ ->
            if (++i == 1) throw ActionFailure("retryable")
            mapOf("connected" to JsonPrimitive(true))
        }
        assertEquals(2, i)
        assertEquals("ok", report.code)
        val progress = mutableListOf<Entry>()
        val started = CompletableDeferred<Unit>()
        val job = launch {
            Library("android", catalog, program).run("listen", onStep = { progress += it }) { _, _ ->
                started.complete(Unit)
                awaitCancellation()
            }
        }
        started.await()
        job.cancelAndJoin()
        assertTrue(job.isCancelled)
        assertEquals("cancelled", progress.single().code)
    }
}
