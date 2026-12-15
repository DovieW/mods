package com.doview.androidmods.actions

import com.doview.androidmods.history.ActionRunCall
import com.doview.androidmods.history.DictationRunTrace
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl

/** Records action payloads and results. Headers, images, recent history, and provider error bodies stay private. */
internal class ActionHistoryApi(
    private val delegate: ActionApi,
    private val trace: DictationRunTrace,
    private val stage: String,
) : ActionApi {
    override suspend fun post(url: String, token: String, body: JsonObject, service: String): JsonObject {
        val endpoint = url.toHttpUrl()
        val decision = endpoint.pathSegments.last() == "decisions"
        val question = (body["questions"] as? JsonArray)?.firstOrNull() as? JsonObject
        val title = when (question?.string("name")) {
            "destination" -> "Destination decision"
            "action" -> "Action decision"
            "assistant_intent" -> "Assistant intent decision"
            else -> "LLM handoff"
        }
        val parts = (body["input"] as? JsonArray)?.firstOrNull()?.let { it as? JsonObject }?.get("content") as? JsonArray
        val inputText = body.string("input") ?: parts?.mapNotNull { it as? JsonObject }
            ?.firstOrNull { it.string("type") == "input_text" }?.string("text")
        val call = ActionRunCall(stage, endpoint.host, body.string("model").orEmpty(), body.string("service_tier"),
            input = inputText?.take(12_000)?.takeIf { decision && trace.instantAction },
            screenContext = parts?.take(parts.recentHistoryIndex())
                ?.any { (it as? JsonObject)?.string("type") == "input_image" } == true,
            requestBody = if (trace.instantAction) inspectableActionRequest(body) else null)
        val index = trace.startActionCall(title, call)
        val response = try {
            delegate.post(url, token, body, service)
        } catch (failure: CancellationException) {
            trace.finishActionCall(index, call.copy(result = "Canceled"))
            throw failure
        } catch (failure: Exception) {
            val status = HTTP_STATUS.find(failure.message.orEmpty())?.value
            trace.finishActionCall(index, call.copy(result = status ?: "Request failed", failed = true))
            throw failure
        }

        val output = when (endpoint.pathSegments.last()) {
            "completions" -> actionChatOutput(response)
            "responses" -> runCatching { actionResponseOutput(response) }.getOrNull()
            else -> null
        }
        val status = response.string("status")
        val usage = response["usage"] as? JsonObject
        val resolved = if (decision) decisionResult(response, question) else
            output?.let { listOfNotNull(it.string("kind"), it.string("action")).joinToString(" · ") }
                ?.takeIf(String::isNotBlank) ?: status?.takeUnless { it == "completed" } ?: "No structured output"
        trace.finishActionCall(index, call.copy(
            servedTier = response.string("service_tier"),
            result = resolved,
            output = output?.string("content")?.take(5000),
            interpretedQuestion = output?.takeIf { trace.instantAction && it.string("kind") in setOf("answer", "search") }
                ?.string("question")?.trim()?.takeIf(String::isNotBlank)?.take(1500),
            inputTokens = ((usage?.get("input_tokens") ?: usage?.get("prompt_tokens")) as? JsonPrimitive)?.intOrNull,
            outputTokens = ((usage?.get("output_tokens") ?: usage?.get("completion_tokens")) as? JsonPrimitive)?.intOrNull,
            failed = !decision && output == null,
        ))
        return response
    }

    private fun decisionResult(response: JsonObject, question: JsonObject?): String {
        val values = (question?.get("choices") as? JsonArray).orEmpty()
            .mapNotNull { (it as? JsonObject)?.string("value") }.toSet()
        val choice = selectDecision(response, values) ?: return "No decision"
        val probability = choice.probability?.let { "${(it * 100).roundToInt()}% probability" }
        val confidence = choice.confidence?.let { "${(it * 100).roundToInt()}% confidence" }
        return listOfNotNull(choice.value, probability, confidence).joinToString(" · ")
    }

    private companion object {
        val HTTP_STATUS = Regex("HTTP [0-9]{3}")
    }
}

internal fun inspectableActionRequest(body: JsonObject): JsonObject {
    val input = body["input"] as? JsonArray ?: return body
    val messages = input.map { item ->
        val message = item as? JsonObject ?: return@map item
        val parts = message["content"] as? JsonArray ?: return@map item
        val historyIndex = parts.recentHistoryIndex()
        val sanitized = parts.take(historyIndex).map { part ->
            if (part is JsonObject && part.string("type") == "input_image") {
                JsonObject(part + ("image_url" to JsonPrimitive("<window screenshot omitted>")))
            } else part
        }
        val content = if (historyIndex == parts.size) sanitized else sanitized + JsonObject(mapOf(
            "type" to JsonPrimitive("input_text"),
            "text" to JsonPrimitive("<recent clipboard and image history omitted>"),
        ))
        JsonObject(message + ("content" to JsonArray(content)))
    }
    return JsonObject(body + ("input" to JsonArray(messages)))
}

private fun JsonArray.recentHistoryIndex(): Int = indices.firstOrNull { index ->
    index > 0 && (get(index) as? JsonObject)?.string("text") == DECISION_HISTORY_LABEL
} ?: size
