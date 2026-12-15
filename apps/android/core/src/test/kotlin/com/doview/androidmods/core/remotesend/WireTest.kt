package com.doview.androidmods.core.remotesend

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.assertFalse

class WireTest {
    @Test
    fun matchesIndependentV1Fixture() {
        val crypto = TransferCrypto(unb64("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"), "00112233-4455-4677-8899-aabbccddeeff")
        assertEquals("tnmTzXJLNbFY1FDxujI-Yv-7re0tOtt91nS4AlpM7s5X2ZIWnPPk4w", b64(crypto.encrypt(1, "Remote Send — אב🙂".encodeToByteArray())))
        assertTrue(crypto.validReceipt("copied", "wglXul1NAIYBht1Xt7mwwL1GKYBiaSPjMS1tQa-cucA"))
        assertFalse(crypto.validReceipt("saved", "wglXul1NAIYBht1Xt7mwwL1GKYBiaSPjMS1tQa-cucA"))
    }
}
