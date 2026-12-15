package com.doview.androidmods.links

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LinkIntentsTest {
    @Test fun forwardsOnlyTheWebAddressToTheSelectedPackage() {
        val url = "https://github.com/org/repo?q=123#test"
        val incoming = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
            setPackage("untrusted.example")
            putExtra("synthetic", true)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            clipData = ClipData.newPlainText("Test", "synthetic")
        }
        val (address, match) = checkNotNull(incomingLink(incoming))
        assertEquals("github.com", match.host)
        assertEquals("/org/repo", match.path)
        val sent = webIntent(address, "test.browser")
        assertEquals(url, sent.dataString)
        assertEquals("test.browser", sent.`package`)
        assertNull(sent.clipData)
        assertNull(sent.extras)
        assertNull(sent.selector)
        assertEquals(0, sent.flags)
    }

    @Test fun rejectsUnrelatedActionsAndNonWebAddresses() {
        assertNull(incomingLink(Intent(Intent.ACTION_SEND, Uri.parse("https://github.com"))))
        assertNull(incomingLink(Intent(Intent.ACTION_VIEW)))
        for (address in listOf("file:///tmp/a", "content://example.org", "intent://github.com",
            "https://github.com@other.test", "https://github.com\\@other.test")) {
            assertNull(incomingLink(Intent(Intent.ACTION_VIEW, Uri.parse(address))))
        }
    }
}
