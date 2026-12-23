package com.doview.androidmods.bluetooth

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class HandoffHttpTest {
    @Test fun authenticationPrecedesDispatch() = runBlocking {
        val response = request("release", "wrong", """{"address":"11:22:33:44:55:66"}""") { _, _ ->
            error("An unauthorized request reached Bluetooth")
        }
        assertEquals(HandoffReply(401, "unauthorized"), response)
    }

    @Test fun contractDispatchesTheAddressAndPreservesVerifiedState() = runBlocking {
        val response = request("connect", "fixture", """{"address":"11:22:33:44:55:66"}""") { action, address ->
            assertEquals(HandoffAction.CONNECT, action)
            assertEquals("11:22:33:44:55:66", address)
            HandoffReply(200, "connected")
        }
        assertEquals(HandoffReply(200, "connected"), response)
    }

    @Test fun unexpectedJsonDoesNotReachBluetooth() = runBlocking {
        for (body in listOf("""{"address":"11:22:33:44:55:aa"}""", """{"address":"11:22:33:44:55:66","force":true}""")) {
            val response = request("release", "fixture", body) { _, _ -> error("Invalid input reached Bluetooth") }
            assertEquals(HandoffReply(400, "invalid_request"), response)
        }
    }

    @Test fun newestPairMustStillBeConnected() {
        val order = EarphoneOrder()
        assertEquals(null, order.newest(emptySet()))
        assertEquals(null, order.newest(setOf("a", "b")))
        order.change("b", true)
        order.change("a", true)
        assertEquals("a", order.newest(setOf("b", "a")))
        assertEquals("b", order.newest(setOf("b", "c")))
        order.change("a", false)
        assertEquals("b", order.newest(setOf("b", "a")))
        order.clear()
        assertEquals("a", order.newest(setOf("a")))
        assertEquals(null, order.newest(setOf("a", "b")))
    }

    @Test fun videoTargetIsAuthenticatedAndReleaseIsSeparate() = runBlocking {
        val address = "11:22:33:44:55:66"
        assertEquals(401, request("video-target", "wrong", "{}") { _, _ -> error("denied") }.code)
        assertEquals(400, request("video-target", "fixture", """{"all":true}""") { _, _ -> error("bad") }.code)
        val reply = request("video-target", "fixture", "{}") { action, _ ->
            assertEquals(HandoffAction.VIDEO_TARGET, action)
            HandoffReply(200, "available", address)
        }
        assertEquals(address, reply.address)
        val result = request("video-release", "fixture", """{"address":"$address"}""") { action, target ->
            assertEquals(HandoffAction.VIDEO_RELEASE, action)
            assertEquals(address, target)
            HandoffReply(409, "target_changed")
        }
        assertEquals(409, result.code)
    }

    private suspend fun request(
        path: String,
        token: String,
        body: String,
        dispatch: suspend (HandoffAction, String) -> HandoffReply,
    ): HandoffReply {
        val raw = "POST /v1/bluetooth/$path HTTP/1.1\r\nAuthorization: Bearer $token\r\n" +
            "Content-Length: ${body.length}\r\n\r\n$body"
        return HandoffHttp("fixture").handle(raw.byteInputStream(), dispatch)
    }
}
