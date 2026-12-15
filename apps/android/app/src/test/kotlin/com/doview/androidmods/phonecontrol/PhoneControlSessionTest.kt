package com.doview.androidmods.phonecontrol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PhoneControlSessionTest {
    private var now = 0L
    private val control = PhoneControlSession { now }

    @Test
    fun pauseWaitsForTheClaimedStepThenBlocksNewWorkThroughResumeNotice() {
        assertEquals("preparing", control.begin("owner", "Check layout", 20))
        assertEquals("preparing", control.claim("owner", "first"))
        now = 2_500
        assertEquals("claimed", control.claim("owner", "first"))
        assertEquals("working", control.claim("owner", "second"))
        control.pause("owner")
        assertEquals("pause_requested", control.status("owner"))
        assertEquals("pause_requested", control.end("owner"))
        control.resume("owner")
        assertEquals("pause_requested", control.claim("owner", "second"))
        assertEquals("wrong_step", control.complete("owner", "second"))
        assertEquals("paused", control.complete("owner", "first"))
        assertEquals("paused", control.claim("owner", "second"))
        control.resume("owner")
        assertEquals("preparing", control.claim("owner", "second"))
        now = 5_000
        assertEquals("claimed", control.claim("owner", "second"))
        assertEquals("active", control.complete("owner", "second"))
        assertEquals("ended", control.end("owner"))
        assertNull(control.current)
    }

    @Test
    fun pauseDuringTheNoticePreventsTheFirstStepAndOtherSessionsCannotTakeOver() {
        control.begin("owner", "Check layout", 20)
        control.pause("owner")
        now = 3_000
        assertEquals("paused", control.status("owner"))
        assertEquals("paused", control.claim("owner", "first"))
        assertEquals("busy", control.begin("other", "Different work", 30))
        assertEquals("busy", control.end("other"))
    }

    @Test
    fun aLostStepExpiresEvenIfItsOwnerPollsStatus() {
        control.begin("owner", "Check layout", 20)
        now = 3_000
        assertEquals("claimed", control.claim("owner", "first"))
        control.pause("owner")
        now = 62_999
        assertEquals("pause_requested", control.status("owner"))
        now = 63_000
        assertEquals("idle", control.status("owner"))
        assertNull(control.current)
        assertEquals("preparing", control.begin("another", "Check again", 20))
        assertEquals("busy", control.complete("owner", "first"))
    }

    @Test
    fun aStandaloneApprovalAllowsExactlyOneStep() {
        assertEquals("permission", control.request("owner", PhoneControlSession.PromptKind.PERMISSION, "Open Settings?"))
        assertEquals("permission", control.claim("owner", "first"))
        assertEquals("busy", control.request("owner", PhoneControlSession.PromptKind.PERMISSION, "Open Chrome?"))
        control.answer("other", true)
        assertEquals("permission", control.status("owner"))
        control.answer("owner", true)
        assertEquals("approved", control.status("owner"))
        assertEquals("claimed", control.claim("owner", "first"))
        assertEquals("finished", control.complete("owner", "first"))
        assertEquals("finished", control.claim("owner", "second"))
    }

    @Test
    fun messagesAndDeclinesDoNotAuthorizeStandaloneControl() {
        assertEquals("message", control.request("owner", PhoneControlSession.PromptKind.MESSAGE, "Testing soon"))
        assertEquals("message", control.claim("owner", "first"))
        control.answer("owner", true)
        assertEquals("acknowledged", control.claim("owner", "first"))
        control.end("owner")
        control.request("owner", PhoneControlSession.PromptKind.PERMISSION, "Open Settings?")
        control.answer("owner", false)
        assertEquals("declined", control.status("owner"))
        assertEquals("declined", control.claim("owner", "first"))
    }
}
