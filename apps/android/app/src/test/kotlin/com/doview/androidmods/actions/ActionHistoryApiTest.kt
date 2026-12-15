package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.ActionCommand
import com.doview.androidmods.core.ActionResolverSettings
import com.doview.androidmods.core.ActionResolverTier
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.core.ModsConfig
import com.doview.androidmods.history.DictationRunTrace
import com.doview.androidmods.settings.ProviderConfig
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonArray

class ActionHistoryApiTest {
    @Test
    fun flowPreviewsUseTheActivePreferenceAndRedactTheWindowImage() = runBlocking {
        val settings = InstantActionsSettings(screenContext = true)
            .setActionPreference(InstantAction.ANSWER_QUESTION, "Keep hardware answers short.")
            .setActionPreference(InstantAction.SEARCH_OBSIDIAN, "Keep hardware answers short.")
        val connection = ActionResolverConnection.openAi("")
        for (kind in FlowRequestKind.entries) {
            val domain = if (kind == FlowRequestKind.ACTION) ActionDomain.OBSIDIAN else ActionDomain.ASSISTANT
            val request = assertNotNull(previewFlowRequest(kind, settings, domain, connection), kind.name)
            val body = request.body.toString()
            assertFalse(body.contains("<example window screenshot>"), kind.name)
            if (kind == FlowRequestKind.SEARCH) {
                assertTrue(body.contains("web_search"))
            } else {
                assertTrue(body.contains("<window screenshot omitted>"), kind.name)
                assertTrue(body.contains("Keep hardware answers short."), kind.name)
            }
        }
    }

    @Test
    fun unavailableAndDisabledActionsStayOutOfRoutingAndKeepTheirPreferences() = runBlocking {
        val preference = "Use the exact note title when spoken."
        val inactiveNote = "A preference for an unavailable tool."
        var settings = InstantActionsSettings()
            .setActionPreference(InstantAction.SEARCH_OBSIDIAN, "  $preference  ")
            .setActionPreference(InstantAction.CHATGPT_RESEARCH, inactiveNote)
            .setActionEnabled(InstantAction.TODOIST, false)
            .setGroupEnabled(ActionDomain.CHATGPT, false)
        assertEquals(settings, ModsConfig.decode(ModsConfig.json.encodeToString(ModsConfig(instantActions = settings))).instantActions)
        assertEquals(preference, settings.actionPreferences[InstantAction.SEARCH_OBSIDIAN.id])
        var calls = 0
        val api = ActionApi { _, _, body, _ ->
            val descriptions = body.getValue("questions").jsonArray.single().jsonObject.getValue("choices").jsonArray
                .associate { it.jsonObject.string("value") to it.jsonObject.string("description") }
            assertFalse("chatgpt" in descriptions)
            assertFalse("todoist" in descriptions)
            assertFalse(body.toString().contains(inactiveNote))
            val choice = when (++calls) {
                1 -> {
                    assertEquals("${ActionDomain.OBSIDIAN.decisionDescription}\n\nUser preferences for search_notes:\n$preference",
                        descriptions["obsidian"])
                    "obsidian"
                }
                2 -> {
                    assertEquals("${InstantAction.SEARCH_OBSIDIAN.decisionDescription}\n\nUser preferences:\n$preference",
                        descriptions[InstantAction.SEARCH_OBSIDIAN.id])
                    "search_notes"
                }
                else -> {
                    assertFalse("obsidian" in descriptions)
                    "dictation"
                }
            }
            objectFrom("""{"answers":[{"type":"choice","choice":"$choice","confidence":0.99}]}""")
        }
        val router = ActionRouter("test-key", api, actionSettings = { settings })
        val route = router.classify("Find my trip note in Obsidian", partial = false)
        assertEquals(ActionRoute(ActionDomain.OBSIDIAN, InstantAction.SEARCH_OBSIDIAN), route)
        assertEquals(ResolvedSpeech.Dictate, router.resolve(SpokenRequest("Start Deep Research in ChatGPT"),
            ActionRoute(ActionDomain.CHATGPT, InstantAction.CHATGPT_RESEARCH)))
        assertEquals(2, calls)
        settings = settings.setGroupEnabled(ActionDomain.OBSIDIAN, false)
        assertEquals(ActionDomain.DICTATION, router.classify("Find my trip note in Obsidian", partial = false)?.domain)
        settings = settings.setGroupEnabled(ActionDomain.OBSIDIAN, true).setGroupEnabled(ActionDomain.CHATGPT, true)
        assertTrue(InstantAction.entries.filter { it.domain == ActionDomain.OBSIDIAN }.all(settings::allows))
        assertTrue(InstantAction.entries.filter { it.domain == ActionDomain.CHATGPT && it.hasDirectIntegration }.all(settings::allows))
        assertFalse(settings.allows(InstantAction.CHATGPT_RESEARCH))
        assertEquals(inactiveNote, settings.actionPreferences[InstantAction.CHATGPT_RESEARCH.id])
    }

    @Test
    fun chatGptAcceptsBlankChatAndRequiresAnImageSourceForSharing(): Unit = runBlocking {
        var payload = """{"kind":"run","action":"chatgpt_new_chat","content":null}"""
        val router = ActionRouter("test-key", ActionApi { _, _, _, _ ->
            objectFrom("""{"status":"completed","output":[{"content":[{"type":"output_text","text":${Json.encodeToString(payload)}}]}]}""")
        })
        val chat = ActionRoute(ActionDomain.CHATGPT, InstantAction.CHATGPT_NEW_CHAT)
        assertEquals(ResolvedSpeech.Run(ActionCommand(InstantAction.CHATGPT_NEW_CHAT, "")),
            router.resolve(SpokenRequest("Open a new chat in ChatGPT"), chat))

        val share = SpokenRequest("Attach the clipboard image to a ChatGPT draft")
        val route = ActionRoute(ActionDomain.CHATGPT, InstantAction.CHATGPT_SHARE_IMAGE)
        payload = """{"kind":"run","action":"chatgpt_share_image","content":"clipboard"}"""
        assertEquals(ResolvedSpeech.Run(ActionCommand(InstantAction.CHATGPT_SHARE_IMAGE, "clipboard")),
            router.resolve(share, route))
        payload = """{"kind":"run","action":"chatgpt_share_image","content":"all photos"}"""
        assertIs<ResolvedSpeech.Ask>(router.resolve(share, route))
    }

    @Test
    fun exactDeviceCommandGoesToTheModelWhenItHasRoutingPreferences() = runBlocking {
        val action = InstantAction.OPEN_APP
        val route = ActionRoute(ActionDomain.ANDROID, action)
        val request = SpokenRequest("Open Chrome")
        val preference = "Ask which profile if I mention work."
        val defaults = InstantActionsSettings()
        var settings = defaults
        var calls = 0
        val api = ActionApi { _, _, body, _ ->
            calls++
            assertTrue(body.string("instructions").orEmpty().contains("User preferences:\n$preference"))
            objectFrom("""{"status":"completed","output":[{"content":[{"type":"output_text","text":
                "{\"kind\":\"run\",\"action\":\"open_app\",\"content\":\"Chrome\"}"}]}]}""")
        }
        val router = ActionRouter("test-key", api, actionSettings = { settings })
        val direct = router.resolve(request, route)
        assertEquals(0, calls)
        settings = defaults.setActionPreference(action, preference)
        assertFalse(router.allowsDirectRun(action))
        assertEquals(direct, router.resolve(request, route))
        assertEquals(1, calls)
    }

    @Test
    fun replaySendsTheImageAndOriginalSpeechWithoutArchivingTheImage() = runBlocking {
        val image = ActionImage("data:image/jpeg;base64,dGVzdA==")
        val trace = DictationRunTrace(null, instantAction = true) { 0L }
        var calls = 0
        val api = ActionApi { url, _, body, _ ->
            val parts = body.getValue("input").jsonArray.single().jsonObject.getValue("content").jsonArray
            assertEquals(image.dataUrl, parts[1].jsonObject.string("image_url"))
            when (++calls) {
                1 -> {
                    assertEquals("Obsidian, can you", parts[0].jsonObject.string("text"))
                    objectFrom("""{"answers":[{"type":"choice","choice":"dictation","confidence":0.36}]}""")
                }
                2 -> {
                    assertEquals("Search Obsidian for train times", parts[0].jsonObject.string("text"))
                    objectFrom("""{"answers":[{"type":"choice","choice":"obsidian","confidence":0.99}]}""")
                }
                3 -> objectFrom("""{"answers":[{"type":"choice","choice":"search_notes","confidence":0.99}]}""")
                else -> {
                    assertTrue(url.endsWith("/responses"))
                    objectFrom("""{"status":"completed","output":[{"content":[{"type":"output_text",
                        "text":"{\"kind\":\"run\",\"action\":\"search_notes\",\"content\":\"train times\"}"}]}]}""")
                }
            }
        }
        val source = ActionEvalCase("screenshot-replay", "Replay", "Search Obsidian for train times",
            ActionEvalExpect("run", "obsidian", "search_notes"), openingText = "Obsidian, can you")
        val router = ActionRouter("key", api, trace = trace, screenImage = { image })
        val actual = evaluateActionCase(source, router)
        assertEquals("Dictation", actual.openingRoute)
        assertEquals("search_notes", actual.action)
        assertEquals(4, calls)
        val run = trace.snapshot()
        assertTrue(run.steps().all { it.call?.screenContext == true })
        assertEquals("Obsidian, can you", run.steps().first().call?.input)
        assertFalse(run.timeline.contains(image.dataUrl))
    }

    @Test
    fun recentHistoryIsOptInLimitedToDecisionsAndOmittedFromRunDetails() = runBlocking {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }
        val texts = listOf("Current clipboard sample", "Older dictation sample")
        val images = listOf("data:image/jpeg;base64,bmV3", "data:image/jpeg;base64,b2xk").map(::ActionImage)
        var settings = ModsConfig.decode("{}").instantActions
        var reads = 0
        val requests = mutableListOf<Pair<String, JsonObject>>()
        val api = ActionApi { url, _, body, _ ->
            requests += url.substringAfterLast('/') to body
            when (body["questions"]?.jsonArray?.single()?.jsonObject?.string("name")) {
                "destination" -> objectFrom("""{"answers":[{"type":"choice","choice":"obsidian"}]}""")
                "action" -> objectFrom("""{"answers":[{"type":"choice","choice":"search_notes"}]}""")
                else -> objectFrom("""{"status":"completed","output":[{"content":[{"type":"output_text",
                    "text":"{\"kind\":\"run\",\"action\":\"search_notes\",\"content\":\"trains\"}"}]}]}""")
            }
        }
        val router = ActionRouter("test-key", api, trace = trace, actionSettings = { settings }, recentHistory = {
            reads++
            DecisionHistory(texts, images)
        })
        val transcript = "Search Obsidian for trains"
        assertFalse(settings.shareRecentText)
        assertFalse(settings.shareRecentImages)
        assertEquals(1, settings.recentHistoryLimit)
        router.classify(transcript, partial = true)
        assertEquals(0, reads)
        assertTrue(requests.all { (_, body) -> body.string("input") == transcript })

        settings = settings.copy(shareRecentText = true, shareRecentImages = true)
        val route = assertNotNull(router.classify(transcript, partial = false))
        assertEquals(1, reads)
        val decisionRequests = requests.drop(2).map { it.second }
        assertEquals(2, decisionRequests.size)
        for (body in decisionRequests) {
            val content = body.getValue("input").jsonArray.single().jsonObject.getValue("content").jsonArray
                .map { it.jsonObject }
            assertEquals(listOf(transcript, DECISION_HISTORY_LABEL, "Recent text 1\n${texts.first()}"),
                content.mapNotNull { it.string("text") })
            assertEquals(listOf(images.first().dataUrl), content.mapNotNull { it.string("image_url") })
        }
        val spoken = SpokenRequest(transcript)
        assertIs<ResolvedSpeech.Run>(router.resolve(spoken, route))
        assertEquals("responses", requests.last().first)
        assertEquals(spoken.input(), requests.last().second.string("input"))

        settings = settings.copy(shareRecentText = false, recentHistoryLimit = 2)
        router.classify(transcript, partial = true)
        val request = requests.last().second.toString()
        assertTrue(images.all { request.contains(it.dataUrl) })
        assertTrue(texts.none(request::contains))
        val saved = trace.snapshot()
        assertTrue(saved.timeline.contains("<recent clipboard and image history omitted>"))
        assertTrue(texts.none(saved.timeline::contains))
        assertTrue(images.none { saved.timeline.contains(it.dataUrl) })
        assertTrue(saved.steps().none { it.call?.screenContext == true })
    }

    @Test
    fun decisionCallsKeepTheirProviderAndHandoffUsesSeparateSettings() = runBlocking {
        var clock = 0L
        val trace = DictationRunTrace("example.editor", instantAction = true) { clock }
        val api = ActionApi { url, key, body, _ ->
            clock += 60
            if (url.endsWith("/decisions")) {
                assertEquals("https://api.openai.com/v1/decisions", url)
                assertEquals(ActionCloud.ROUTING_MODEL, body.string("model"))
                assertEquals("decision-test-key", key)
                objectFrom("""{"answers":[{"type":"choice","choice":"todoist","confidence":0.91}]}""")
            } else {
                assertEquals("https://resolver.example/v1/responses", url)
                assertEquals("handoff-model", body.string("model"))
                assertEquals("default", body.string("service_tier"))
                assertEquals("resolver-test-key", key)
                objectFrom("""{"status":"completed","service_tier":"default","usage":{"input_tokens":56,"output_tokens":13},
                    "output":[{"content":[{"type":"output_text","text":"{\"kind\":\"run\",\"action\":\"create_task\",\"content\":\"Buy milk tomorrow\"}"}]}]}""")
            }
        }
        val resolver = ActionResolverConnection(
            ProviderConfig("https://resolver.example/v1", "handoff-model", "resolver-test-key"),
            ActionResolverTier.STANDARD,
        )
        val router = ActionRouter("decision-test-key", api, resolver = { resolver }, trace = trace)
        val route = checkNotNull(router.classify("Remind me to buy milk tomorrow", partial = false, stage = "Opening audio"))
        assertIs<ResolvedSpeech.Run>(router.resolve(SpokenRequest("Remind me to buy milk tomorrow"), route))

        val run = trace.snapshot()
        assertEquals(listOf("Destination decision", "LLM handoff"), run.steps().map { it.name })
        val calls = run.steps().map { checkNotNull(it.call) }
        assertEquals(listOf("Opening audio", "Full transcript"), calls.map { it.stage })
        assertEquals(listOf(60L, 60L), calls.map { it.durationMs })
        assertEquals("todoist · 91% confidence", calls.first().result)
        val handoff = calls.last()
        assertEquals("resolver.example", handoff.provider)
        assertEquals("Buy milk tomorrow", handoff.output)
        assertEquals(56, handoff.inputTokens)
        assertEquals("default", handoff.servedTier)
        assertFalse(run.timeline.contains("test-key"))
        assertEquals("Remind me to buy milk tomorrow", calls.first().input)
        assertEquals(null, handoff.input)
        assertTrue(handoff.requestBody?.string("instructions").orEmpty().contains("candidate is"))
        assertEquals("gpt-6-luna", calls.first().requestBody?.string("model"))
    }

    private fun objectFrom(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    @Test
    fun groqHandoffRecordsTheInterpretedQuestionAndUsageWithoutSharingTheImage() = runBlocking {
        val trace = DictationRunTrace(null, instantAction = true) { 0L }
        val image = ActionImage("data:image/jpeg;base64,dGVzdA==")
        val api = ActionApi { url, key, body, _ ->
            assertEquals("${ProviderConfig.GROQ_ENDPOINT}/chat/completions", url)
            assertEquals("shared-groq-key", key)
            assertEquals(ActionResolverSettings.GROQ_DEFAULT_MODEL, body.string("model"))
            assertEquals("json_object", body.getValue("response_format").jsonObject.string("type"))
            assertFalse("service_tier" in body)
            assertFalse(image.dataUrl in body.toString())
            assertEquals("Find a train", body.getValue("messages").jsonArray.last().jsonObject.string("content"))
            assertTrue(body.getValue("messages").jsonArray.first().jsonObject.string("content").orEmpty().contains("plus question"))
            objectFrom("""{"choices":[{"finish_reason":"stop","message":{
                "content":"{\"kind\":\"answer\",\"action\":null,\"question\":\"How can I find a train?\",\"content\":\"Check a transit planner.\"}"}}],
                "usage":{"prompt_tokens":40,"completion_tokens":14}}""")
        }
        val resolver = ActionResolverConnection(
            ProviderConfig(ProviderConfig.GROQ_ENDPOINT, ActionResolverSettings.GROQ_DEFAULT_MODEL, "shared-groq-key"),
            ActionResolverTier.PROJECT, chatCompletions = true,
        )
        val result = ActionCloud.resolve(resolver, "Find a train", "Interpret the request", listOf("answer_question"),
            ActionHistoryApi(api, trace, "Full transcript"), image, answerQuestion = true)
        assertEquals("Check a transit planner.", result?.string("content"))
        val call = checkNotNull(trace.snapshot().steps().single().call)
        assertEquals("answer", call.result)
        assertEquals("How can I find a train?", call.interpretedQuestion)
        assertEquals(40, call.inputTokens)
        assertEquals(14, call.outputTokens)
        assertFalse(call.screenContext)
        assertFalse(call.failed)
    }
}
