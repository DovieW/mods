package com.doview.androidmods.quickactions

import com.doview.androidmods.settings.ProviderUse
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Intent
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.dictation.Transcriber
import com.doview.androidmods.mods
import com.doview.androidmods.ui.ModBackButton
import com.doview.androidmods.ui.ModsTheme
import dev.patrickgold.florisboard.R
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class VoiceNoteActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shared = sharedAudio()
        val invalidShare = intent.action != null && shared == null
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            val unavailable by mods.settingsUnavailable.collectAsStateWithLifecycle()
            var source by rememberSaveable { mutableStateOf(shared?.toString()) }
            var transcript by rememberSaveable { mutableStateOf("") }
            var problem by rememberSaveable {
                mutableStateOf(if (invalidShare) "Share one audio file or choose a file to transcribe." else null)
            }
            var job by remember { mutableStateOf<Job?>(null) }
            val scope = rememberCoroutineScope()
            val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
                if (uri?.scheme == ContentResolver.SCHEME_CONTENT) {
                    source = uri.toString()
                    transcript = ""
                    problem = null
                }
            }

            ModsTheme {
                Scaffold(topBar = {
                    TopAppBar(title = { Text(stringResource(R.string.mods_transcribe_file)) }, navigationIcon = {
                        ModBackButton(::finish)
                    })
                }) { padding ->
                    Column(Modifier.padding(padding).padding(20.dp).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(12.dp)) {

                        if (unavailable) Text("Android Mods settings couldn’t be opened.")
                        problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                        if (job != null) {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            Text("Transcribing…")
                            TextButton(onClick = { job?.cancel() }) { Text("Cancel") }
                        } else {
                            if (transcript.isNotBlank()) {
                                SelectionContainer { Text(transcript) }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(onClick = {
                                        getSystemService(ClipboardManager::class.java)
                                            .setPrimaryClip(ClipData.newPlainText("Transcript", transcript))
                                    }) { Text("Copy") }
                                    OutlinedButton(onClick = {
                                        startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                                            .putExtra(Intent.EXTRA_TEXT, transcript), null))
                                    }) { Text("Share") }
                                }
                            } else if (source != null) {
                                Text("Transcribe sends the audio to your selected file transcription provider.")
                                Button(enabled = config != null, onClick = {
                                    val settings = config?.dictation ?: return@Button
                                    val audio = Uri.parse(source ?: return@Button)
                                    job = scope.launch {
                                        problem = null
                                        try { transcript = transcribe(audio, settings) }
                                        catch (failure: CancellationException) { throw failure }
                                        catch (failure: VoiceNoteException) { problem = failure.message }
                                        catch (_: Exception) { problem = "Transcription failed. Check your file provider and try again." }
                                        finally { job = null }
                                    }
                                }) { Text("Transcribe") }
                            }
                            OutlinedButton(onClick = { picker.launch(arrayOf("audio/*", "application/ogg")) }) { Text("Choose audio file") }
                        }
                    }
                }
            }
        }
    }

    private fun sharedAudio(): Uri? {
        val type = intent.type
        if (intent.action != Intent.ACTION_SEND || (type?.startsWith("audio/") != true && type != "application/ogg")) return null
        val clip = intent.clipData
        if (clip != null && clip.itemCount != 1) return null
        val extra = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        val item = clip?.getItemAt(0)?.uri
        if (extra != null && item != null && extra != item) return null
        return (extra ?: item)?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT }
    }

    private suspend fun transcribe(uri: Uri, settings: DictationSettings): String {
        val provider = withContext(Dispatchers.IO) { mods.settings.readFileProvider(settings, ProviderUse.VOICE_NOTES) }
        if (!provider.ready) throw VoiceNoteException("Configure a file transcription provider in Dictation.")
        return withContext(Dispatchers.IO) {
            val file = File.createTempFile("voice-note-", ".tmp", cacheDir)
            var audio = file
            try {
                val header = try {
                    val input = contentResolver.openInputStream(uri) ?: throw IOException()
                    input.use { source ->
                        file.outputStream().use { output ->
                            val buffer = ByteArray(32 * 1024)
                            var total = 0L
                            while (true) {
                                ensureActive()
                                val count = source.read(buffer)
                                if (count < 0) break
                                total += count
                                if (total > 20 * 1024 * 1024L) throw VoiceNoteException("Choose an audio file under 20 MB.")
                                output.write(buffer, 0, count)
                            }
                        }
                    }
                    file.inputStream().use { it.readNBytesCompat(12) }
                } catch (failure: VoiceNoteException) {
                    throw failure
                } catch (_: IOException) {
                    throw VoiceNoteException("The audio couldn’t be opened. Share or choose it again.")
                } catch (_: SecurityException) {
                    throw VoiceNoteException("Access to this audio expired. Share or choose it again.")
                }
                val extension = audioExtension(header) ?: throw VoiceNoteException("Choose a supported audio file such as Ogg, MP3, M4A, or WAV.")
                val audioOnly = runCatching {
                    val extractor = MediaExtractor()
                    try {
                        extractor.setDataSource(file.path)
                        (0 until extractor.trackCount).any {
                            extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
                        } && (0 until extractor.trackCount).none {
                            extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
                        }
                    } finally { extractor.release() }
                }.getOrDefault(false)
                if (!audioOnly) throw VoiceNoteException("This file doesn’t contain readable audio.")
                val upload = File(file.parentFile, "${file.nameWithoutExtension}.$extension")
                if (!file.renameTo(upload)) throw IOException()
                audio = upload
                Transcriber().transcribe(provider, audio, settings).ifBlank {
                    throw VoiceNoteException("The transcription provider didn’t detect any speech.")
                }
            } finally { audio.delete() }
        }
    }
}

private class VoiceNoteException(message: String) : IOException(message)

private fun java.io.InputStream.readNBytesCompat(count: Int): ByteArray {
    val result = ByteArray(count)
    var offset = 0
    while (offset < count) {
        val read = read(result, offset, count - offset)
        if (read < 0) break
        offset += read
    }
    return result.copyOf(offset)
}

internal fun audioExtension(header: ByteArray): String? {
    val start = header.decodeToString()
    return when {
        start.startsWith("OggS") -> "ogg"
        start.startsWith("fLaC") -> "flac"
        start.startsWith("RIFF") && start.endsWith("WAVE") -> "wav"
        header.size >= 8 && header.copyOfRange(4, 8).decodeToString() == "ftyp" -> "m4a"
        header.size >= 4 && header.take(4).map { it.toInt() and 0xff } == listOf(0x1a, 0x45, 0xdf, 0xa3) -> "webm"
        start.startsWith("ID3") || (header.size >= 2 && header[0].toInt() == -1 && header[1].toInt() and 0xe0 == 0xe0) -> "mp3"
        else -> null
    }
}
