package com.doview.androidmods.remotesend

import com.doview.androidmods.core.remotesend.Invite
import com.doview.androidmods.core.remotesend.b64
import com.doview.androidmods.core.remotesend.remoteJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class PairingInvitationTest {
    private val now = System.currentTimeMillis() / 1000
    private val invite = Invite(1, "https://receiver.example", "be1a1e46-8e09-4c80-916b-ee519f784dbc",
        b64(ByteArray(32)), b64(ByteArray(32)), now + 60)
    private fun code(value: Invite = invite) = b64(remoteJson.encodeToString(value).encodeToByteArray())

    @Test fun linksAndPastedCodesUseTheSameInvitation() {
        val link = "dovie-android-mods://remote-send/pair?code=${code()}&transport=relay"
        assertEquals(readInvitation("\n${code()}\n", true), readPairingLink(link))
        assertTrue(readPairingLink(link).relay)
        assertFailsWith<IllegalArgumentException> { readPairingLink("$link&transport=tailnet") }
        assertFailsWith<IllegalArgumentException> { readPairingLink(link.replace("/pair?", "/other?")) }
    }

    @Test fun rejectsExpiredAndCleartextReceivers() {
        assertFailsWith<IllegalArgumentException> { readInvitation(code(invite.copy(expires_at = now)), false, now) }
        assertFailsWith<IllegalArgumentException> { readInvitation(code(invite.copy(url = "http://receiver.example")), false, now) }
    }
}
