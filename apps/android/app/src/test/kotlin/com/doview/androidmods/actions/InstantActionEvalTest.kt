package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.InstantAction
import java.io.File
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assume.assumeTrue

class InstantActionEvalTest {
    private val suite = actionEvalJson.decodeFromString<ActionEvalSuite>(
        File(requireNotNull(System.getProperty("actionEvalCases"))).readText(),
    )

    @Test
    fun eachActionAndDestinationHasCoverage() {
        assertEquals(1, suite.schema)
        val all = suite.cases + suite.contracts
        assertEquals(all.size, all.map { it.id }.distinct().size)
        assertTrue(suite.cases.all { it.target in suite.groups })
        val supported = InstantAction.entries.filter(InstantAction::hasDirectIntegration)
        for (action in supported) {
            val cases = suite.cases.filter { it.target == action.id }
            assertTrue(cases.any { it.expected.action == action.id && it.expected.kind in setOf("run", "answer") },
                "${action.id} needs a successful case")
            assertTrue(cases.any { it.expected.kind in setOf("clarify", "dictate", "cancel", "unavailable", "no_decision") },
                "${action.id} needs a boundary case")
        }
        val supportedDomains = supported.map(InstantAction::domain).toSet() +
            setOf(ActionDomain.DICTATION, ActionDomain.CANCEL, ActionDomain.NEEDS_CONTEXT)
        for (domain in supportedDomains) {
            assertTrue(suite.cases.any { it.expected.domain == domain.id }, "${domain.id} needs a destination case")
        }
        assertTrue(suite.cases.any { it.opening && it.expected.domain == "dictation" })
        assertTrue(suite.cases.any { it.reply != null && it.expected.asked == true })
    }

    @Test
    fun localPoliciesAndProductionRoutingContractsMatch() = runBlocking {
        val reportPath = System.getProperty("actionEvalResult").orEmpty()
        assumeTrue("Scripted evals require -PactionEvalResult", reportPath.isNotBlank())
        val caseId = System.getProperty("actionEvalCase").orEmpty()
        val localCases = suite.cases.filter { it.local != null && (caseId.isBlank() || it.id == caseId) }
        val contracts = suite.contracts.filter { caseId.isBlank() || it.id == caseId }
        require(localCases.isNotEmpty() || contracts.isNotEmpty()) { "No scripted eval for $caseId" }
        val checks = buildList {
            for (case in localCases) {
                val expected = case.local ?: continue
                val actual = localPolicy(case.spoken, expected)
                add(row(case, "local policy", expected, actual,
                    if (actual == expected) emptyList() else listOf("Local behavior differs")))
            }
            for (case in contracts) {
                var calls = 0
                val api = ActionApi { url, _, body, _ ->
                    val reply = case.replies.getOrNull(calls++) ?: error("Unexpected request $calls in ${case.id}")
                    if ("choice" in reply) {
                        assertTrue(url.endsWith("/decisions"))
                        assertEquals("choice", body["questions"]!!.jsonArray.single().jsonObject.string("type"))
                        buildJsonObject {
                            putJsonArray("answers") {
                                addJsonObject {
                                    put("type", "choice")
                                    put("choice", reply.getValue("choice"))
                                    put("confidence", reply["confidence"] ?: JsonPrimitive(0.99))
                                    reply["probabilities"]?.let { put("probabilities", it) }
                                }
                            }
                        }
                    } else {
                        assertTrue(url.endsWith("/responses"))
                        val format = body.getValue("text").jsonObject.getValue("format").jsonObject
                        assertEquals("instant_action", format.string("name"))
                        val fields = format.getValue("schema").jsonObject.getValue("properties").jsonObject
                        assertEquals(case.replies.any { it.string("choice") in setOf("assistant", "answer") }, "question" in fields, case.id)
                        val followUp = case.reply
                        if (calls == case.replies.size && followUp != null) {
                            assertTrue(body.string("input").orEmpty().contains("Speaker replied: $followUp"))
                        }
                        buildJsonObject {
                            put("status", "completed")
                            putJsonArray("output") {
                                addJsonObject {
                                    putJsonArray("content") {
                                        addJsonObject {
                                            put("type", "output_text")
                                            put("text", reply.toString())
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                val actual = evaluateActionCase(case, ActionRouter("synthetic-key", api))
                assertEquals(case.replies.size, calls, case.id)
                add(row(case, "routing contract", actionEvalJson.encodeToJsonElement(case.expected).jsonObject,
                    actionEvalJson.encodeToJsonElement(actual).jsonObject, checkActionEval(case.expected, actual)))
            }
        }
        File(reportPath).apply {
            parentFile?.mkdirs()
            writeText(buildJsonObject {
                put("generated_at", Instant.now().toString())
                put("semantic_cases", if (caseId.isBlank()) suite.cases.size else localCases.size)
                put("contract_cases", contracts.size)
                put("action_types", InstantAction.entries.count(InstantAction::hasDirectIntegration))
                put("checks", JsonArray(checks))
            }.toString() + "\n")
        }
        val failed = checks.filter { it["passed"]?.jsonPrimitive?.boolean == false }
        assertTrue(failed.isEmpty(), failed.joinToString("\n"))
    }

    @Test
    fun budgetStopsBeforeA21stRequest() = runBlocking {
        var calls = 0
        val budget = ActionEvalBudget(ActionApi { _, _, _, _ -> calls++; buildJsonObject {} })
        repeat(20) { budget.post("https://api.openai.com/v1/decisions", "", buildJsonObject {}, "") }
        assertFailsWith<IllegalStateException> {
            budget.post("https://api.openai.com/v1/decisions", "", buildJsonObject {}, "")
        }
        assertEquals(20, calls)
        assertEquals(20, budget.requests)
    }

    @Test
    fun historyKeepsEachAttemptAndOnlyContinuesMatchingCases() {
        val (completed, failed) = suite.cases
        val first = ActionEvalRecord(
            "first", "2026-12-07T20:00:00Z", "All action types", "model-a", listOf(completed, failed),
            ActionEvalRun(listOf(ActionEvalResult(completed.id, ActionEvalActual("run"), emptyList())), 2, 2),
            finished = true,
        )
        val second = first.copy(id = "second", run = ActionEvalRun(
            listOf(ActionEvalResult(failed.id, ActionEvalActual("error"), listOf("HTTP 429"), 1)), 1, 2, "HTTP 429",
        ))
        val history = listOf(first, second)
        assertEquals(history, actionEvalJson.decodeFromString<List<ActionEvalRecord>>(actionEvalJson.encodeToString(history)))
        assertEquals(listOf(failed), actionEvalPendingCases(listOf(completed, failed), history, "model-a"))
        assertEquals(listOf(completed), actionEvalPendingCases(listOf(completed), history, "model-b"))
        val revised = completed.copy(spoken = "A revised scenario")
        assertEquals(listOf(revised), actionEvalPendingCases(listOf(revised), history, "model-a"))
    }

    @Test
    fun earlierModelSnapshotsCanStillBeRead() {
        val old = """{"results":[],"requests":5,"selected":8}"""
        assertEquals(ActionEvalRun(emptyList(), 5, 8), actionEvalJson.decodeFromString<ActionEvalRun>(old))
    }

    private fun localPolicy(spoken: String, expected: JsonObject) = buildJsonObject {
        val local = CommandPhrases.local(spoken)
        val installed = setOf("chrome", "maps", "google calendar", "todoist", "chatgpt")
        if ("action" in expected) put("action", local?.action?.id?.let(::JsonPrimitive) ?: JsonNull)
        if ("content" in expected) put("content", local?.content?.let(::JsonPrimitive) ?: JsonNull)
        if ("exact" in expected) put("exact", CommandPhrases.exactDeviceCommand(spoken, installed) != null)
        if ("revision" in expected) put("revision", CommandPhrases.signalsRevision(spoken))
        if ("literal" in expected) put("literal", CommandPhrases.literalText(spoken)?.let(::JsonPrimitive) ?: JsonNull)
    }

    private fun row(case: ActionEvalCase, type: String, expected: JsonObject, actual: JsonObject, failures: List<String>) =
        buildJsonObject {
            put("id", case.id)
            put("title", case.title)
            put("spoken", case.spoken)
            case.reply?.let { put("reply", it) }
            put("type", type)
            put("expected", expected)
            put("actual", actual)
            put("passed", failures.isEmpty())
            put("failures", JsonArray(failures.map(::JsonPrimitive)))
        }
}
