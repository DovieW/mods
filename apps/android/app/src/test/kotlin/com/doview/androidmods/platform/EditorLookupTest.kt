package com.doview.androidmods.platform

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class EditorLookupTest {
    private val messages = "com.google.android.apps.messaging"
    private val composer = "$messages:id/compose_message_text"
    private val search = "bitpit.launcher:id/search_src_text"

    @Test fun focusedFieldWinsEvenInMessages() {
        assertEquals("recipient", findInsertionEditor(messages, "recipient", { error("unexpected lookup") },
            { error("unexpected tree scan") }, { it }))
    }

    @Test fun messagesCanLocateTheComposerBeyondTheTreeScan() {
        assertEquals(composer, findInsertionEditor(messages, null, { listOf(it) },
            { error("unexpected tree scan") }, { it }))
        assertNull(findInsertionEditor(messages, null, { listOf(it, it) }, { emptySequence() }, { it }))
    }

    @Test fun launcherSearchMustBeUnambiguous() {
        fun lookup(pkg: String, vararg fields: String) =
            findInsertionEditor(pkg, null, { emptyList() }, { fields.asSequence() }, { it })
        assertEquals(search, lookup("bitpit.launcher", search))
        assertNull(lookup("bitpit.launcher", search, "rename"))
        assertNull(lookup("com.example", search))
        assertNull(lookup("bitpit.launcher"))
    }
}
