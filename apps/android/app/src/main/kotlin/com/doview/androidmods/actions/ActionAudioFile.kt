package com.doview.androidmods.actions

import dev.patrickgold.florisboard.dictate.audio.AudioWav
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal fun writeActionAudio(file: File, samples: ShortArray) {
    val pcm = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    pcm.asShortBuffer().put(samples)
    file.outputStream().use { output ->
        output.write(AudioWav.header(16_000, 1, 16, pcm.array().size.toLong()))
        output.write(pcm.array())
    }
}
