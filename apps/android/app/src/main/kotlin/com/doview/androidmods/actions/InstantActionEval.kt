package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.ActionPhrase
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.settings.ProviderConfig
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

internal const val MAX_ACTION_EVAL_REQUESTS = 20
private val evalApps = setOf("chrome", "maps", "google calendar", "todoist", "chatgpt")

internal val actionEvalJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

@Serializable
internal data class ActionEvalSuite(
    val schema: Int,
    val groups: Map<String, String>,
    val cases: List<ActionEvalCase>,
    val contracts: List<ActionEvalCase>,
)

@Serializable
internal data class ActionEvalCase(
    val id: String,
    val title: String,
    val spoken: String,
    val expected: ActionEvalExpect,
    val target: String = "contract",
    val opening: Boolean = false,
    val reply: String? = null,
    val local: JsonObject? = null,
    val replies: List<JsonObject> = emptyList(),
    val openingText: String? = null,
    val requireActionPhrase: Boolean = false,
    val openingComplete: Boolean = false,
    val inAssistantChat: Boolean = false,
    val activationPhrase: String = ActionPhrase.TAKE_ACTION.label,
)

@Serializable
internal data class ActionEvalExpect(
    val kind: String,
    val domain: String? = null,
    val action: String? = null,
    val exact: String? = null,
    val contains: List<String> = emptyList(),
    val excludes: List<String> = emptyList(),
    val asked: Boolean? = null,
    val questionContains: List<String> = emptyList(),
    val questionExcludes: List<String> = emptyList(),
)

@Serializable
internal data class ActionEvalActual(
    val kind: String,
    val domain: String? = null,
    val action: String? = null,
    val content: String? = null,
    val asked: Boolean = false,
    val openingRoute: String? = null,
    val question: String? = null,
)

@Serializable
internal data class ActionEvalResult(
    val id: String,
    val actual: ActionEvalActual,
    val failures: List<String>,
    val requests: Int = 0,
)

@Serializable
internal data class ActionEvalRun(
    val results: List<ActionEvalResult>,
    val requests: Int,
    val selected: Int,
    val stoppedBy: String? = null,
)

internal fun checkActionEval(expected: ActionEvalExpect, actual: ActionEvalActual): List<String> = buildList {
    if (expected.kind != actual.kind) add("Expected ${expected.kind}. Got ${actual.kind}.")
    expected.domain?.takeIf { it != actual.domain }?.let { add("Expected destination $it. Got ${actual.domain ?: "none"}.") }
    expected.action?.takeIf { it != actual.action }?.let { add("Expected action $it. Got ${actual.action ?: "none"}.") }
    expected.asked?.takeIf { it != actual.asked }?.let { add("Expected a clarification before the answer") }
    val content = actual.content.orEmpty().trim()
    if (expected.exact != null && content != expected.exact) add("Expected content “${expected.exact}”")
    expected.contains.filterNot { content.contains(it, ignoreCase = true) }.forEach { add("Missing “$it”") }
    expected.excludes.filter { content.contains(it, ignoreCase = true) }.forEach { add("Unexpected “$it”") }
    val question = actual.question.orEmpty()
    expected.questionContains.filterNot { question.contains(it, ignoreCase = true) }.forEach { add("Question missing “$it”") }
    expected.questionExcludes.filter { question.contains(it, ignoreCase = true) }.forEach { add("Question includes “$it”") }
}

internal suspend fun evaluateActionCase(test: ActionEvalCase, router: ActionRouter): ActionEvalActual {
    val policy = InstantActionsSettings(
        requireActionPhrase = test.requireActionPhrase,
        actionPhrase = ActionPhrase.CUSTOM,
        customActionPhrase = test.activationPhrase,
    )
    val input = policy.routingInput(test.spoken, test.inAssistantChat)
    if (test.opening && policy.requiresPhrase(test.inAssistantChat)) return ActionEvalActual("no_decision")
    if (!test.opening) {
        input?.let(CommandPhrases::literalText)?.let { return ActionEvalActual("dictate", "dictation", content = it) }
        if (input == null) return ActionEvalActual("dictate", "dictation", content = test.spoken)
        CommandPhrases.exactDeviceCommand(input, evalApps)?.takeIf { router.allowsDirectRun(it.action) }?.let {
            return ActionEvalActual("run", it.action.domain.id, it.action.id, it.content)
        }
    }
    val openingRoute = test.openingText?.takeUnless { policy.requiresPhrase(test.inAssistantChat) }?.takeIf(String::isNotBlank)?.let {
        router.classify(it, partial = !test.openingComplete, stage = "Opening audio", inAssistantChat = test.inAssistantChat)
    }
    val openingLabel = test.openingText?.let {
        listOfNotNull(openingRoute?.domain?.title, openingRoute?.action?.id).joinToString(" · ").ifBlank { "No decision returned" }
    }
    val initialRoute = if (test.opening) router.classify(test.spoken, partial = true, inAssistantChat = test.inAssistantChat)
        else router.finalChoice(test.spoken, test.openingText?.let { RoutedPrefix(it, openingRoute) }, inAssistantChat = test.inAssistantChat)
    if (test.opening) return ActionEvalActual(
        if (initialRoute == null) "no_decision" else "route", initialRoute?.domain?.id, initialRoute?.action?.id,
    )
    var route = initialRoute ?: return ActionEvalActual("dictate", "dictation", content = test.spoken, openingRoute = openingLabel)
    var request = SpokenRequest(checkNotNull(input))
    var resolution = resolveEvalAction(router, request, route)
    val asked = resolution is ResolvedSpeech.Ask
    if (resolution is ResolvedSpeech.Ask && test.reply != null) {
        request = request.withAnswer(resolution.question, test.reply)
        route = route.afterReply(test.reply) { router.classify(request.input(), partial = false, speakerText = request.speakerText()) }
        resolution = resolveEvalAction(router, request, route)
    }
    val action = route.action?.id
    val domain = route.domain.id
    return when (resolution) {
        ResolvedSpeech.Dictate -> ActionEvalActual("dictate", domain, action, test.spoken, asked)
        ResolvedSpeech.Cancel -> ActionEvalActual("cancel", domain, action, asked = asked)
        is ResolvedSpeech.Ask -> ActionEvalActual("clarify", domain, action, resolution.question, asked)
        is ResolvedSpeech.Answer -> ActionEvalActual("answer", domain, action, resolution.text, asked,
            question = resolution.question)
        is ResolvedSpeech.Run -> {
            val command = resolution.command
            val kind = if (command.action == InstantAction.SETTINGS && CommandPhrases.setting(command.content) == null) {
                "unavailable"
            } else "run"
            ActionEvalActual(kind, domain, command.action.id, command.content, asked)
        }
    }.copy(openingRoute = openingLabel)
}

private suspend fun resolveEvalAction(router: ActionRouter, request: SpokenRequest, route: ActionRoute): ResolvedSpeech {
    val result = router.resolve(request, route)
    if (result is ResolvedSpeech.Run && result.command.action == InstantAction.OPEN_APP &&
        result.command.content.lowercase() !in evalApps
    ) return ResolvedSpeech.Ask("Which installed app should I open?")
    return result
}

internal class ActionEvalRequestLimit : IllegalStateException()

internal class ActionEvalBudget(private val api: ActionApi = ActionCloud) : ActionApi {
    var requests = 0
        private set

    override suspend fun post(url: String, token: String, body: JsonObject, service: String): JsonObject {
        countRequest()
        return api.post(url, token, body, service)
    }

    override suspend fun webSearch(token: String, body: JsonObject, progress: (String) -> Unit): JsonObject {
        countRequest()
        return api.webSearch(token, body, progress)
    }

    private fun countRequest() {
        if (requests >= MAX_ACTION_EVAL_REQUESTS) throw ActionEvalRequestLimit()
        requests++
    }
}

internal suspend fun runActionEval(
    cases: List<ActionEvalCase>,
    provider: ProviderConfig,
    budget: ActionEvalBudget,
    resolver: ActionResolverConnection = ActionResolverConnection.openAi(provider.token),
    image: ActionImage? = null,
    settings: InstantActionsSettings = DEFAULT_ACTION_SETTINGS,
    onProgress: suspend (ActionEvalRun) -> Unit,
): ActionEvalRun {
    require(provider.openAi && provider.token.isNotBlank()) { "Configure OpenAI under Dictation → Transcription" }
    val results = mutableListOf<ActionEvalResult>()
    fun snapshot(stoppedBy: String? = null) = ActionEvalRun(results.toList(), budget.requests, cases.size, stoppedBy)
    for (test in cases) {
        if (budget.requests >= MAX_ACTION_EVAL_REQUESTS) return snapshot("budget")
        val before = budget.requests
        val actual = try {
            val caseSettings = settings.copy(actionPhrase = ActionPhrase.CUSTOM, customActionPhrase = test.activationPhrase)
            val router = ActionRouter(provider.token, budget, resolver = { resolver }, screenImage = { image },
                actionSettings = { caseSettings })
            evaluateActionCase(test, router)
        } catch (_: ActionEvalRequestLimit) {
            return snapshot("budget")
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: Exception) {
            val status = Regex("HTTP [0-9]{3}").find(failure.message.orEmpty())?.value
            val message = status ?: "Action provider request failed"
            results += ActionEvalResult(test.id, ActionEvalActual("error"), listOf(message), budget.requests - before)
            onProgress(snapshot())
            if (status in setOf("HTTP 401", "HTTP 403", "HTTP 429")) return snapshot(status)
            continue
        }
        results += ActionEvalResult(test.id, actual, checkActionEval(test.expected, actual), budget.requests - before)
        onProgress(snapshot())
    }
    return snapshot()
}
