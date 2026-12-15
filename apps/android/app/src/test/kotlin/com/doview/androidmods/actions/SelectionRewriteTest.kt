package com.doview.androidmods.actions

import kotlin.test.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*

class SelectionRewriteTest {
    @Test fun rewriteUsesOnlyTheSelectionAndInstruction() = runBlocking {
        val api = ActionApi { _, _, request, _ ->
            val input = Json.parseToJsonElement(request.string("input")!!).jsonObject
            assertEquals(setOf("selected_text", "editing_instruction"), input.keys)
            assertEquals("Before", input.string("selected_text"))
            assertEquals("formal", input.string("editing_instruction"))
            val output = """{"kind":"run","action":"rewrite_selection","content":" After "}"""
            Json.parseToJsonElement("""{"status":"completed","output":[{"content":[{"type":"output_text","text":${JsonPrimitive(output)}}]}]}""").jsonObject
        }
        assertEquals(" After ", ActionRouter("test", api).rewriteSelection("Before", "formal"))
    }

    @Test fun incompleteReplyCannotReplaceSelection() = runBlocking {
        val api = ActionApi { _, _, _, _ -> buildJsonObject { put("status", "incomplete") } }
        assertNull(ActionRouter("test", api).rewriteSelection("Before", ""))
    }
}
