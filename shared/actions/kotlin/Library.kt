package com.doview.actions

import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
data class Action(
    val id: String, val platform: String, val title: String, val owner: String, val keywords: List<String>,
    val inputs: Map<String, String>, val outputs: Map<String, String>, val requires: List<String>,
    val interaction: String, val contexts: List<String>, val retryable: Boolean
)

@Serializable
data class Catalog(val version: Int, val actions: List<Action>)

@Serializable
data class Routine(
    val version: Int, val id: String, val name: String, val platform: String,
    val steps: List<JsonObject>, val inputs: Map<String, String> = emptyMap(),
    val description: String? = null,
)

@Serializable
data class Entry(val action: String, val code: String, val ms: Long)
@Serializable
data class Report(val id: String, val code: String, val source: String, val steps: List<Entry>, val ms: Long)
class ActionFailure(val code: String) : Exception(code)
typealias Values = Map<String, JsonPrimitive>
typealias Handler = suspend (Action, Values) -> Values

private val name = Regex("[a-z][a-z0-9-]{0,62}")
val resourceTypes = setOf("device", "app", "group", "url", "vault", "note")
private val ranges = mapOf("percent" to 0..100, "minutes" to 1..1440, "seconds" to 1..86400)
private val types = resourceTypes + ranges.keys + "bool"

private fun JsonElement.label(): String = jsonPrimitive.also { require(it.isString) }.content
private fun JsonObject.number(k: String, default: Int, range: IntRange): Int =
    get(k)?.jsonPrimitive?.let { require(!it.isString && it.int in range); it.int } ?: default

private fun JsonObject.fields(required: Set<String>, vararg optional: String) {
    require(keys.containsAll(required) && (keys - required - optional.toSet()).isEmpty()) { "Invalid fields" }
}

private fun JsonElement.literal(type: String): Boolean {
    val v = jsonPrimitive
    return when (type) {
        "bool" -> !v.isString && v.booleanOrNull != null
        in ranges -> !v.isString && v.intOrNull?.let { it in ranges.getValue(type) } == true
        else -> type in resourceTypes && v.isString && name.matches(v.content)
    }
}

private fun JsonObject.parameters(expected: Map<String, String>, scope: Map<String, String>) {
    val params = get("parameters")?.jsonObject ?: JsonObject(emptyMap())
    params.fields(expected.keys)
    for ((k, kind) in expected) {
        val value = params.getValue(k)
        if (value is JsonObject) {
            value.fields(setOf("result"))
            require(scope[value.getValue("result").label()] == kind) { "Missing or incompatible result" }
        } else require(value.literal(kind)) { "Expected $kind" }
    }
}

private fun JsonElement.resolve(env: Values): JsonPrimitive =
    if (this is JsonObject) env[getValue("result").label()] ?: throw ActionFailure("missing-result")
    else jsonPrimitive

data class Line(val depth: Int, val title: String, val step: JsonObject)
private fun elapsed(start: Long) = (System.nanoTime() - start) / 1_000_000L

class Library(platform: String, catalog: Catalog, definitions: JsonArray) {
    val actions = catalog.actions.filter { it.platform == platform }.associateBy { it.id }
    val routines = definitions.map {
        val raw = it.jsonObject
        raw.fields(setOf("id", "version", "name", "platform", "steps"), "description", "inputs")
        raw["description"]?.label()
        Json.decodeFromJsonElement<Routine>(raw).also { r ->
            require(raw.getValue("version") == JsonPrimitive(1) && r.platform == platform && name.matches(r.id))
            require(r.name.isNotBlank() && r.name.codePointCount(0, r.name.length) <= 80)
            r.description?.let { text -> require(text.isNotBlank() && text.codePointCount(0, text.length) <= 240) }
            require(!(r.name + r.description.orEmpty()).contains(Regex("[\\p{C}\\p{Zl}\\p{Zp}]")))
            require(r.inputs.all { (k, v) -> name.matches(k) && v in types })
        }
    }.associateBy { it.id }

    init {
        require(catalog.version == 1 && routines.size == definitions.size && routines.size <= 100)
        routines.keys.forEach { preview(it) }
    }

    fun preview(id: String): List<Line> {
        val lines = mutableListOf<Line>()
        var budget = 100
        fun visit(steps: List<JsonObject>, scope: MutableMap<String, String>, stack: Set<String>, depth: Int) {
            require(depth <= 8 && steps.size in 1..100) { "Invalid steps or nesting" }
            for (step in steps) {
                require(--budget >= 0) { "More than 100 expanded steps" }
                when {
                    "delayMs" in step -> {
                        step.fields(setOf("delayMs"))
                        lines += Line(depth, "Wait ${step.number("delayMs", 0, 1..15000)} ms", step)
                    }
                    "if" in step -> {
                        step.fields(setOf("if", "then"), "else")
                        val test = step.getValue("if").jsonObject
                        test.fields(setOf("result", "equals"))
                        val ref = test.getValue("result").label()
                        val equals = test.getValue("equals")
                        require(equals.literal(scope.getValue(ref))) { "Invalid condition" }
                        lines += Line(depth, "If $ref = $equals", step)
                        for (key in listOf("then", "else")) step[key]?.let { branch ->
                            if (key == "else") lines += Line(depth, "Otherwise", step)
                            visit(branch.jsonArray.map { it.jsonObject }, scope.toMutableMap(), stack, depth + 1)
                        }
                    }
                    "call" in step -> {
                        step.fields(setOf("call"), "parameters")
                        val child = routines.getValue(step.getValue("call").label())
                        require(child.id !in stack) { "Recursive routine" }
                        step.parameters(child.inputs, scope)
                        lines += Line(depth, child.name, step)
                        visit(child.steps, child.inputs.mapKeys { "input." + it.key }.toMutableMap(), stack + child.id, depth + 1)
                    }
                    else -> {
                        step.fields(setOf("action"), "parameters", "timeoutMs", "retries", "onError", "saveAs")
                        val spec = actions.getValue(step.getValue("action").label())
                        step.number("timeoutMs", 15000, 100..25000)
                        step.number("retries", 0, 0..(if (spec.retryable) 2 else 0))
                        require(step["onError"]?.label() in setOf(null, "stop", "continue"))
                        step.parameters(spec.inputs, scope)
                        step["saveAs"]?.label()?.let { alias ->
                            require(name.matches(alias) && alias != "input" && "$alias.ok" !in scope)
                            scope["$alias.ok"] = "bool"
                            spec.outputs.forEach { (k, kind) -> scope["$alias.$k"] = kind }
                        }
                        lines += Line(depth, spec.title, step)
                    }
                }
            }
        }
        val root = routines.getValue(id)
        visit(root.steps, root.inputs.mapKeys { "input." + it.key }.toMutableMap(), setOf(id), 1)
        return lines
    }

    fun checkInputs(id: String, inputs: Values) {
        val root = routines.getValue(id)
        require(inputs.keys == root.inputs.keys && inputs.all { (k,v) -> v.literal(root.inputs.getValue(k)) })
    }

    suspend fun run(
        id: String, source: String = "manual", inputs: Values = emptyMap(),
        onStep: (Entry) -> Unit = {}, invoke: Handler,
    ): Report {
        checkInputs(id, inputs)
        val root = routines.getValue(id)
        val events = mutableListOf<Entry>()
        val start = System.nanoTime()
        suspend fun walk(steps: List<JsonObject>, env: MutableMap<String, JsonPrimitive>) {
            for (step in steps) {
                currentCoroutineContext().ensureActive()
                if ("delayMs" in step) {
                    delay(step.getValue("delayMs").jsonPrimitive.long)
                    continue
                }
                if ("if" in step) {
                    val test = step.getValue("if").jsonObject
                    val branch = if (test.resolve(env) == test["equals"]) "then" else "else"
                    step[branch]?.let { walk(it.jsonArray.map { v -> v.jsonObject }, env.toMutableMap()) }
                    continue
                }
                val params = step["parameters"]?.jsonObject.orEmpty().mapValues { it.value.resolve(env) }
                if ("call" in step) {
                    val child = routines.getValue(step.getValue("call").label())
                    walk(child.steps, params.mapKeys { "input." + it.key }.toMutableMap())
                    continue
                }
                val spec = actions.getValue(step.getValue("action").label())
                val begin = System.nanoTime()
                var code = "ok"
                val alias = step["saveAs"]?.label()
                try {
                    if (source !in spec.contexts) throw ActionFailure("not-allowed")
                    val out = withTimeoutOrNull(step.number("timeoutMs", 15000, 100..25000).toLong()) {
                        repeat(step.number("retries", 0, 0..2)) {
                            try { return@withTimeoutOrNull invoke(spec, params) }
                            catch (e: ActionFailure) { if (e.code != "retryable") throw e; delay(300) }
                        }
                        invoke(spec, params)
                    } ?: throw ActionFailure("timeout")
                    currentCoroutineContext().ensureActive()
                    if (out.keys != spec.outputs.keys || out.any { (k,v) -> !v.literal(spec.outputs.getValue(k)) })
                        throw ActionFailure("invalid-result")
                    if (alias != null) out.forEach { (k,v) -> env["$alias.$k"] = v }
                } catch (e: CancellationException) {
                    code = "cancelled"
                    throw e
                } catch (e: Exception) {
                    code = (e as? ActionFailure)?.code?.takeIf { it != "ok" && name.matches(it) } ?: "failed"
                    if (code in setOf("cancelled", "timeout", "not-allowed") || step["onError"]?.label() != "continue")
                        throw ActionFailure(code)
                } finally {
                    if (alias != null) env["$alias.ok"] = JsonPrimitive(code == "ok")
                    events += Entry(spec.id, code, elapsed(begin)).also(onStep)
                }
            }
        }
        val code = try {
            walk(root.steps, inputs.mapKeys { "input." + it.key }.toMutableMap())
            if (events.any { it.code != "ok" }) "partial" else "ok"
        } catch (e: ActionFailure) { e.code }
        return Report(id, code, source, events, elapsed(start))
    }
}
