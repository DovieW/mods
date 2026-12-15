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
