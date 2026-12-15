package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.history.DictationRunTrace
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okio.Buffer

class ActionWebSearchTest {
    @Test
    fun searchStreamsProgressAndExposesCitationsForMultipleLookups() {
        val buffer = Buffer()
        val events = listOf(
            """{"type":"response.web_search_call.searching","item_id":"first"}""",
            """{"type":"response.web_search_call.searching","item_id":"second"}""",
            """{"type":"response.output_text.delta","delta":"Example"}""",
            """{"type":"response.output_text.delta","delta":" answer"}""",
            """{"type":"response.completed","response":$answerJson}""",
        )
        events.forEach { event ->
            event.lineSequence().forEach { buffer.writeUtf8("data: $it\n") }
            buffer.writeByte('\n'.code)
        }
        val progress = mutableListOf<String>()
        val answer = assertNotNull(parseWebSearchAnswer(readWebSearchStream(buffer, progress::add)))
        assertEquals(listOf("Searching the web", "Web lookup 2", "Writing answer"), progress)
        assertEquals(2, answer.calls)
        assertEquals("Example answer.", answer.text)
        assertEquals(listOf("https://example.com/"), answer.citations.map { it.url })
        assertEquals(15, answer.citations.single().offset)
    }

    @Test
    fun lookupUsesOnlyTheCleanedQuestionAndItsOwnOpenAiToolCall() = runBlocking {
        val trace = DictationRunTrace(null, instantAction = true) { 0 }
        val api = ActionApi { url, token, body, _ ->
            assertEquals(ActionWebSearch.ENDPOINT, url)
            assertEquals("test-key", token)
            if ("tools" in body) {
                assertEquals("web_search", body.getValue("tools").jsonArray.single().jsonObject.string("type"))
                assertEquals("required", body.string("tool_choice"))
                assertEquals("4", body.string("max_tool_calls"))
                assertEquals("What time is the last train tonight?", body.string("input"))
                assertFalse("some filler" in body.toString())
                json(answerJson)
            } else {
                assertTrue(body.string("instructions").orEmpty().contains("raw voice transcription"))
                assertTrue(body.string("input").orEmpty().contains("some filler"))
                json("""{"status":"completed","output":[{"content":[{"type":"output_text","text":
                    "{\"kind\":\"search\",\"question\":\"What time is the last train tonight?\",\"action\":null,\"content\":null}"}]}]}""")
            }
        }
        val result = ActionRouter("test-key", api, trace = trace).resolve(
            SpokenRequest("Could you look up, some filler, what time the last train is tonight?"),
            ActionRoute(ActionDomain.ASSISTANT, InstantAction.ANSWER_QUESTION),
        )
        assertIs<ResolvedSpeech.Answer>(result)
        assertEquals("What time is the last train tonight?", result.question)
        assertEquals("Example answer.", result.text)
        assertEquals(listOf("LLM handoff", "Web search"), trace.snapshot().steps().map { it.name })
        assertEquals(result.citations, trace.snapshot().steps().last().call?.citations)
    }

    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private val answerJson = """{"status":"completed","output":[
        {"type":"web_search_call","status":"completed"},{"type":"web_search_call","status":"completed"},
        {"type":"message","content":[{"type":"output_text","text":"Example answer.","annotations":[
        {"type":"url_citation","url":"https://example.com/","title":"Example","end_index":15},
        {"type":"url_citation","url":"javascript:alert(1)","title":"Test","end_index":15}]}]}]}"""
}
