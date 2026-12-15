package com.doview.androidmods.platform

import android.app.UiAutomation
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.patrickgold.florisboard.app.FlorisAppActivity
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class InAppPlaybackControlsTest {
    @Test
    fun whatsappVideoWithHiddenControlsAndNoMediaSession() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        ActivityScenario.launch(FlorisAppActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                activity.setContent {
                    Text("Video", Modifier.semantics { contentDescription = "Chat video" })
                }
            }
            val root = awaitControl(automation, instrumentation.targetContext.packageName, "Chat video")
            checkHiddenControls(root, instrumentation.targetContext.getSystemService(AudioManager::class.java))
        }
    }

    private fun checkHiddenControls(root: AccessibilityNodeInfo, audio: AudioManager) {
        val samples = ShortArray(16_000)
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(16_000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(samples.size * 2)
            .setTransferMode(AudioTrack.MODE_STATIC)
            .build()
        try {
            assertTrue(track.write(samples, 0, samples.size) == samples.size)
            assertTrue(track.setLoopPoints(0, samples.size, -1) == AudioTrack.SUCCESS)
            track.play()
            awaitMedia(audio, true)
            assertTrue(InAppPlaybackControls.isPlaying(root, "com.whatsapp", audio))
            assertTrue(InAppPlaybackControls.isPlaying(root, "com.whatsapp.w4b", audio))
            assertFalse(InAppPlaybackControls.isPlaying(root, "org.telegram.messenger", audio))
            track.pause()
            awaitMedia(audio, false)
            assertFalse(InAppPlaybackControls.isPlaying(root, "com.whatsapp", audio))
            assertFalse(InAppPlaybackControls.isPlaying(root, "com.whatsapp.w4b", audio))
        } finally {
            track.release()
        }
    }

    private fun awaitMedia(audio: AudioManager, playing: Boolean) {
        val deadline = SystemClock.uptimeMillis() + 5_000
        do {
            val active = audio.isMusicActive || audio.activePlaybackConfigurations.any {
                it.audioAttributes.usage == AudioAttributes.USAGE_MEDIA
            }
            if (active == playing) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Timed out waiting for media playback state $playing")
    }

    @Test
    fun findsComposePlaybackControlInTheVisibleTree() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        val playing = mutableStateOf(true)
        ActivityScenario.launch(FlorisAppActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                activity.setContent {
                    val label = if (playing.value) "Pause audio attachment" else "Play audio attachment"
                    Button(onClick = {}, modifier = Modifier.semantics { contentDescription = label }) {
                        Text("Voice message")
                    }
                }
            }
            val packageName = instrumentation.targetContext.packageName
            val playingRoot = awaitControl(automation, packageName, "Pause audio attachment")
            assertTrue("The visible Compose button should indicate active playback",
                InAppPlaybackControls.hasVisiblePauseControl(playingRoot, packageName))
            scenario.onActivity { playing.value = false }
            val pausedRoot = awaitControl(automation, packageName, "Play audio attachment")
            assertFalse(InAppPlaybackControls.hasVisiblePauseControl(pausedRoot, packageName))
        }
    }

    private fun awaitControl(automation: UiAutomation, packageName: String, label: String): AccessibilityNodeInfo {
        val timeout = SystemClock.uptimeMillis() + 5_000
        do {
            val root = automation.rootInActiveWindow
            if (root?.packageName?.toString() == packageName &&
                Composer.nodes(root, limit = 60).any { it.contentDescription?.toString() == label }
            ) return root
            SystemClock.sleep(75)
        } while (SystemClock.uptimeMillis() < timeout)
        error("The fixture did not expose the $label control")
    }
}
