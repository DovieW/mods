package com.doview.androidmods.actions

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.test.Test
import kotlin.test.assertEquals

class Pcm16To24Test {
    @Test
    fun savedAudioReplayUsesTheSelectedPace() {
        assertEquals(10_000L, liveReplayElapsedMs(samplesSent = 160_000, speed = 1))
        assertEquals(5_000L, liveReplayElapsedMs(samplesSent = 160_000, speed = 2))
        assertEquals(50L, liveReplayElapsedMs(samplesSent = 1_600, speed = 2))
    }

    @Test
    fun previewResamplingIsContinuousAcrossMicrophoneFrames() {
        val converter = Pcm16To24()
        val converted = converter.convert(shortArrayOf(0, 30)) + converter.convert(shortArrayOf(60, 90))
        val pcm = ByteBuffer.wrap(converted).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(listOf(0, 20, 40, 60, 80), List(converted.size / 2) { pcm.short.toInt() })
    }

    @Test
    fun threeSecondPrefixStaysThreeSecondsAtTheRealtimeSampleRate() {
        val converter = Pcm16To24()
        repeat(150) { converter.convert(ShortArray(320)) }
        assertEquals(71_999, converter.outputSamples)
    }
}
