package com.doview.androidmods.platform

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GoogleMessagesSendTest {
    @Test
    fun recognizesTheComposerSendLabels() {
        listOf(
            "Send message",
            "Send SMS",
            "Send MMS",
            "Send encrypted message",
            "Send satellite message",
            "Send message as Example with profile photo",
            "Send encrypted message as Example with profile photo",
        ).forEach { assertTrue(it, isGoogleMessagesSendLabel(it)) }
    }

    @Test
    fun excludesOtherSendControls() {
        listOf(
            "Send",
            "Send feedback",
            "Send recording",
            "Send SMS with selected location Home",
            "Send message with selected location Home",
        ).forEach { assertFalse(it, isGoogleMessagesSendLabel(it)) }
    }
}
