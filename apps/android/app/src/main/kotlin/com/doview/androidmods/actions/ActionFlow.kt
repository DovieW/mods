package com.doview.androidmods.actions

import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

internal enum class FlowRequestKind(val question: String?) {
    OPENING("destination"), DESTINATION("destination"), ASSISTANT("assistant_intent"), ACTION("action"),
    DETAILS(null), REPLY_DESTINATION("destination"), REPLY_DETAILS(null), SEARCH(null),
}

internal data class FlowRequest(val url: String, val body: JsonObject)

internal suspend fun previewFlowRequest(
    kind: FlowRequestKind,
    settings: InstantActionsSettings,
    domain: ActionDomain,
    connection: ActionResolverConnection,
): FlowRequest? {
    val preview = settings.copy(enabled = true)
    val action = InstantAction.entries.firstOrNull { it.domain == domain && preview.allows(it) }
    val original = "I have a question for AI. What is the fifth month in the calendar year?"
    val spoken = SpokenRequest(original)
    val followUp = spoken.withAnswer("Which calendar do you mean?", "The Gregorian calendar.")
    if (kind == FlowRequestKind.SEARCH) return FlowRequest(ActionWebSearch.ENDPOINT,
        ActionWebSearch.requestBody("What time does the public library open today?"))
    if (kind == FlowRequestKind.ACTION && InstantAction.entries.count { it.domain == domain && preview.allows(it) } < 2) return null
    if (kind in setOf(FlowRequestKind.DETAILS, FlowRequestKind.REPLY_DETAILS) && action == null) return null
    if (kind == FlowRequestKind.ASSISTANT && !preview.allows(InstantAction.ANSWER_QUESTION)) return null

    var request: FlowRequest? = null
    val api = ActionApi { url, _, body, _ ->
        val question = ((body["questions"] as? JsonArray)?.firstOrNull() as? JsonObject)?.string("name")
        if (request == null && question == kind.question) request = FlowRequest(url, inspectableActionRequest(body))
        val choice = when (question) {
            "destination" -> if (kind == FlowRequestKind.ACTION) domain.id else "dictation"
            "action" -> action?.id
            "assistant_intent" -> "dictation"
            else -> null
        }
        buildJsonObject {
            if (choice != null) putJsonArray("answers") {
                addJsonObject { put("type", "choice"); put("choice", choice); put("confidence", 1.0) }
            }
        }
    }
    val router = ActionRouter("", api, resolver = { connection },
        screenImage = { if (preview.screenContext) ActionImage("<example window screenshot>") else null },
        actionSettings = { preview })
    when (kind) {
        FlowRequestKind.OPENING -> router.classify("I have a question for AI", partial = true)
        FlowRequestKind.DESTINATION, FlowRequestKind.ASSISTANT, FlowRequestKind.ACTION -> router.classify(original, partial = false)
        FlowRequestKind.DETAILS -> router.resolve(spoken, ActionRoute(domain, action))
        FlowRequestKind.REPLY_DESTINATION -> router.classify(followUp.input(), partial = false)
        FlowRequestKind.REPLY_DETAILS -> router.resolve(followUp, ActionRoute(domain, action))
        FlowRequestKind.SEARCH -> Unit
    }
    return request
}
