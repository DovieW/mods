package com.doview.androidmods.remotesend

import com.doview.androidmods.core.remotesend.*
import java.io.IOException
import kotlin.test.*

class DeliveryPolicyTest {
    private val pair = "6755a89d-a097-4bdd-99a2-9cfa230ddace"
    private val fallback = "29688962-6067-496f-8c2c-9899525ae912"
    private val id = "63b515ad-6e59-4be2-952c-8db595f0790a"
    private val secret = b64(ByteArray(32))
    private val single = Device(pair, "Fake", "https://direct.example/", secret, secret, false)
    private val dual = single.copy(additionalRoute = DeviceRoute(fallback, "https://relay.example/", secret, true))
    private val manifest = Manifest(id, "paste", null, emptyList(), paste_session = fallback)
    private val payload = b64(TransferCrypto(unb64(secret), id).encrypt(0, remoteJson.encodeToString(manifest).encodeToByteArray()))
    private val job = Outgoing(pair, CreateTransfer(id, "paste", 0, payload, fallback), 0, 1, allowAlternate = true)

    @Test fun originalPairingKeepsItsKeyWithoutConfigurationAccess() {
        val old = """{"pairId":"$pair","name":"Fake","url":"https://direct.example/","token":"$secret","key":"$secret","relay":false}"""
        assertEquals(single, remoteJson.decodeFromString<Device>(old))
        assertFalse("preferences" in single.approved)
        val queue = """{"pairId":"$pair","request":${remoteJson.encodeToString(job.request)},"parts":0,"state":"uploading"}"""
        val pending = remoteJson.decodeFromString<Outgoing>(queue)
        assertFalse(pending.allowAlternate)
        assertEquals("direct", dual.statusRoute(pending).kind)
        assertEquals(listOf("direct"), dual.uploadRoutes(pending).map { it.kind })
    }

    @Test fun neverFailOverDiagnosticsOrExpandLocalPermissions() {
        assertEquals(listOf("direct", "relay"), dual.uploadRoutes(job).map { it.kind })
        val diagnostic = job.copy(directOnly = true)
        assertEquals(listOf("direct"), dual.uploadRoutes(diagnostic).map { it.kind })
        assertFalse(dual.copy(routePreference = RoutePreference.RELAY).canSendDiagnostics)
        assertTrue(dual.copy(routePreference = RoutePreference.RELAY).uploadRoutes(diagnostic).isEmpty())
        assertFalse(dual.copy(approved = setOf("paste")).canSendDiagnostics)
        val files = manifest.copy(items = listOf(Item("file", "f", "text/plain", 0, "")))
        assertFalse(dual.copy(approved = setOf("paste")).permits(files))
        assertTrue(dual.permits(files))
    }

    @Test fun durableCommitIsStatusOnlyEvenIfTheServerStillSaysUploading() {
        val pending = job.copy(state = "unconfirmed", route = "relay", commitStarted = true)
        val recovered = remoteJson.decodeFromString<Outgoing>(remoteJson.encodeToString(pending))
        val route = dual.statusRoute(recovered)
        assertEquals("relay", route.kind)
        assertTrue(dual.uploadRoutes(recovered).isEmpty())
        val status = TransferStatus(id, fallback, "uploading")
        assertEquals(pending, recovered.withReceipt(dual, route, status))
        assertFails { recovered.withReceipt(dual, route, status.copy(pair_id = pair)) }
        assertFailsWith<IOException> { recovered.withReceipt(dual, route, status.copy(state = "paste_requested")) }
        assertFailsWith<IOException> { dual.copy(routePreference = RoutePreference.DIRECT).statusRoute(recovered) }
        assertEquals(payload, recovered.request.manifest)
        assertEquals("queued", recovered.withReceipt(dual, route, status.copy(state = "queued")).state)
    }

    @Test fun sessionAndLifetimeSurviveInterruption() {
        assertEquals(manifest, job.openManifest(dual))
        assertFails { job.copy(request = job.request.copy(paste_session = id)).openManifest(dual) }
        assertFalse(job.expired(60_000))
        assertTrue(job.expired(60_001))
        assertFalse(job.copy(request = job.request.copy(action = "save")).expired(86_400_000))
    }
}
