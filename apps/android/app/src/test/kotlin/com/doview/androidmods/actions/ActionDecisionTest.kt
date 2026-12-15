package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.history.DictationRunTrace
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

class ActionDecisionTest {
    @Test
    fun highestAllowedProbabilityWinsAndHistoryShowsIt() = runBlocking {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }
        var requests = 0
        val api = ActionApi { _, _, body, _ ->
            requests++
            assertEquals("destination", body.getValue("questions").jsonArray.single().jsonObject.string("name"))
            json("""{"answers":[{"type":"choice","choice":"dictation","confidence":0.41,"probabilities":[
                {"value":"unknown","probability":0.98},{"value":"dictation","probability":0.34},
                {"value":"todoist","probability":0.37},{"value":"cancel","probability":0.29}]}]}""")
        }
        val route = ActionRouter("test-key", api, trace = trace).classify("Add a task to Todoist", partial = false)
        assertEquals(ActionRoute(ActionDomain.TODOIST, InstantAction.TODOIST), route)
        assertEquals(1, requests)
        assertEquals("todoist · 37% probability", trace.snapshot().steps().single().call?.result)
    }

    @Test
    fun contextFromOpeningIsRecheckedAndReplyCanChooseTheDestination() = runBlocking {
        val requests = mutableListOf<String?>()
        val router = ActionRouter("test-key", ActionApi { _, _, body, _ ->
            val question = body.getValue("questions").jsonArray.single().jsonObject
            requests += question.string("name")
            val choices = question.getValue("choices").jsonArray.map { it.jsonObject.string("value") }
            assertFalse("undecided" in choices)
            val winner = if (requests.size < 3) "needs_context" else "todoist"
            json("""{"answers":[{"type":"choice","choice":"$winner","confidence":0.39}]}""")
        })
        val speech = "Android Mods, do that for me."
        val opening = checkNotNull(router.classify(speech, partial = true))
        assertFalse(router.canReuseOpeningChoice(opening, speech, speech))
        val final = checkNotNull(router.classify(speech, partial = false))
        assertEquals(ActionDomain.NEEDS_CONTEXT, final.domain)
        val ask = assertIs<ResolvedSpeech.Ask>(router.resolve(SpokenRequest(speech), final))
        assertEquals("What would you like Android Mods to do?", ask.question)
        val reply = "A Todoist task to buy milk."
        assertTrue(final.rerouteAfter(reply))
        val updated = router.classify(SpokenRequest(speech).withAnswer(ask.question, reply).input(), partial = false)
        assertEquals(ActionRoute(ActionDomain.TODOIST, InstantAction.TODOIST), updated)
        assertEquals(listOf<String?>("destination", "destination", "destination"), requests)
    }

    @Test
    fun operationThatNeedsContextAsksEvenIfDetailsGuessAnAction() = runBlocking {
        val router = ActionRouter("test-key", ActionApi { _, _, body, _ ->
            val question = (body["questions"]?.jsonArray?.singleOrNull() as? JsonObject)?.string("name")
            when (question) {
                "destination" -> json("""{"answers":[{"type":"choice","choice":"obsidian"}]}""")
                "action" -> json("""{"answers":[{"type":"choice","choice":"needs_context"}]}""")
                else -> json("""{"status":"completed","output":[{"content":[{"type":"output_text","text":
                    "{\"kind\":\"run\",\"action\":\"append_daily\",\"content\":\"Something\"}"}]}]}""")
            }
        })
        val request = SpokenRequest("In Obsidian, do something for me.")
        val route = checkNotNull(router.classify(request.original, partial = false))
        assertTrue(route.needsContext)
        assertEquals("What would you like me to do in Obsidian?",
            assertIs<ResolvedSpeech.Ask>(router.resolve(request, route)).question)
    }

    @Test
    fun explicitAssistantQuestionCanBeConfirmedAfterDictationWins() = runBlocking {
        val router = ActionRouter("test-key", ActionApi { _, _, body, _ ->
            val name = body.getValue("questions").jsonArray.single().jsonObject.string("name")
            val winner = if (name == "assistant_intent") "answer" else "dictation"
            json("""{"answers":[{"type":"choice","choice":"$winner","confidence":0.61}]}""")
        })
        assertEquals(ActionRoute(ActionDomain.ASSISTANT, InstantAction.ANSWER_QUESTION),
            router.classify("I have a question for AI. What is the fifth month?", partial = false))
    }

    @Test
    fun verboseProgressReportsEachDecisionWithoutAHistoryTrace() = runBlocking {
        val events = mutableListOf<ActionProgress>()
        val api = ActionApi { _, _, body, _ ->
            val name = body.getValue("questions").jsonArray.single().jsonObject.string("name")
            val winner = if (name == "destination") "obsidian" else "search_notes"
            json("""{"answers":[{"type":"choice","choice":"$winner","confidence":0.39}]}""")
        }
        val router = ActionRouter("test-key", api, observeProgress = { events += it })
        assertEquals(ActionRoute(ActionDomain.OBSIDIAN, InstantAction.SEARCH_OBSIDIAN),
            router.classify("Search Obsidian for notes about bikes", partial = true, stage = "Opening audio"))
        assertEquals(listOf("Opening · Destination", "Opening · Destination · obsidian",
            "Opening · Action choice", "Opening · Action choice · search notes"), events.map { it.label })
        assertEquals(listOf(ActionProgress.State.RUNNING, ActionProgress.State.DONE,
            ActionProgress.State.RUNNING, ActionProgress.State.DONE), events.map { it.state })
        assertEquals(2, events.map { it.id }.distinct().size)
    }

    private fun json(value: String): JsonObject = Json.parseToJsonElement(value).jsonObject
}
