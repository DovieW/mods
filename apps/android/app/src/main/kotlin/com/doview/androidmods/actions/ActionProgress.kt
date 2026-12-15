package com.doview.androidmods.actions

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

internal data class ActionProgress(val id: Any, val label: String, val state: State) {
    enum class State { RUNNING, DONE, WAITING, FAILED }
}

internal class ActionProgressApi(
    private val delegate: ActionApi,
    private val stage: String,
    private val update: (ActionProgress) -> Unit,
) : ActionApi {
    override suspend fun post(url: String, token: String, body: JsonObject, service: String): JsonObject {
        val question = (body["questions"] as? JsonArray)?.singleOrNull() as? JsonObject
        val label = when (question?.string("name")) {
            "destination" -> "Destination"
            "action" -> "Action choice"
            "assistant_intent" -> "Ask AI check"
            else -> "Action details"
        }
        val title = when (stage) {
            "Opening audio" -> "Opening · $label"
            "Follow-up" -> "Reply · $label"
            else -> label
        }
        val id = Any()
        update(ActionProgress(id, title, ActionProgress.State.RUNNING))
        return try {
            delegate.post(url, token, body, service).also { response ->
                val choices = (question?.get("choices") as? JsonArray).orEmpty()
                    .mapNotNull { (it as? JsonObject)?.string("value") }.toSet()
                val result = if (question == null) null else selectDecision(response, choices)?.value
                val resultLabel = when (result) {
                    "needs_context" -> "needs more context"
                    "assistant" -> "Ask AI"
                    else -> result?.replace('_', ' ')
                }
                update(ActionProgress(id, listOfNotNull(title, resultLabel).joinToString(" · "),
                    if (question != null && result == null) ActionProgress.State.FAILED else ActionProgress.State.DONE))
            }
        } catch (failure: CancellationException) {
            update(ActionProgress(id, "$title · interrupted", ActionProgress.State.FAILED))
            throw failure
        } catch (failure: Exception) {
            update(ActionProgress(id, "$title · failed", ActionProgress.State.FAILED))
            throw failure
        }
    }
}
