package com.doview.androidmods.quickactions

import com.doview.androidmods.settings.ProviderUse
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.actions.ActionCloud
import com.doview.androidmods.actions.ActionImage
import com.doview.androidmods.mods
import com.doview.androidmods.obsidian.ObsidianShareActivity
import com.doview.androidmods.platform.Destination
import com.doview.androidmods.platform.ModsAccessibilityService
import com.doview.androidmods.platform.closeTransientTask
import com.doview.androidmods.ui.ModBackButton
import com.doview.androidmods.ui.ModsTheme
import com.doview.androidmods.ui.OverlayActionRow
import com.doview.androidmods.ui.OverlayDesign
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.roundToInt

internal class ImageToolsActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val origin = intent.getStringExtra(ORIGIN_APP)?.let { Destination(it, intent.getIntExtra(ORIGIN_WINDOW, -1)) }
        setContent {
            BackHandler { closeTransientTask() }
            val config by mods.config.collectAsStateWithLifecycle()
            var source by rememberSaveable { mutableStateOf(intent.data?.toString()) }
            val uri = source?.let(Uri::parse)
            val scope = rememberCoroutineScope()
            val image by produceState<ImageSource?>(null, source) {
                value = null
                if (uri?.scheme == "content") {
                    value = withContext(Dispatchers.IO) { runCatching { loadImage(uri) }.getOrNull() }
                }
            }
            var crop by remember(source) { mutableStateOf<Rect?>(null) }
            var selecting by rememberSaveable(source) { mutableStateOf(false) }
            var transcript by rememberSaveable(source) { mutableStateOf<String?>(null) }
            var status by remember { mutableStateOf<String?>(null) }
            var work by remember { mutableStateOf<Job?>(null) }
            val choose = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
                if (it != null) {
                    source = it.toString()
                    status = null
                }
            }
            fun perform(action: suspend () -> String?) {
                work = scope.launch {
                    status = null
                    try { status = action() }
                    catch (failure: CancellationException) { throw failure }
                    catch (_: Exception) { status = "Couldn’t finish. Check access or the configured model, then retry." }
                    finally { work = null }
                }
            }
            val saveDocument = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/jpeg")) { destination ->
                val current = image
                if (destination != null && current != null) perform {
                    withContext(Dispatchers.IO) { writeImage(destination, current, original = false) }
                    "Saved. Select the image from your conversation’s attachment picker."
                }
            }
            ModsTheme {
                Scaffold(topBar = { TopAppBar(title = { Text("Image tools") }, navigationIcon = {
                    ModBackButton { closeTransientTask() }
                }) }) { padding ->
                    Column(Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(OverlayDesign.ActionGap.dp)) {
                        val current = image
                        if (current == null) Text(if (source == null) "Choose an image to extract text or save for attachment."
                            else "Opening image… Choose it again if the file is no longer available.")
                        else {
                            CropPreview(current.bitmap, crop, selecting && work == null) {
                                crop = it
                                transcript = null
                            }
                            OverlayActionRow() {
                                OutlinedButton(enabled = work == null, onClick = {
                                    selecting = !selecting
                                    if (!selecting && crop != null) {
                                        crop = null
                                        transcript = null
                                    }
                                }) { Text(if (selecting) "Use whole image" else "Select area") }
                                TextButton(enabled = work == null, onClick = {
                                    choose.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                                }) { Text("Choose another") }
                            }
                            if (selecting && crop == null) Text("Drag across the text to select it.")
                            if (work == null) {
                                Text("Extract text sends the selected area to your OCR model.")
                                Button(onClick = { perform {
                                    val currentConfig = mods.config.value ?: return@perform "Settings are unavailable."
                                    val ocr = currentConfig.ocr
                                    val resolver = ocr.resolver ?: currentConfig.instantActions.resolver
                                    val connection = withContext(Dispatchers.IO) { mods.settings.readActionResolver(resolver, ProviderUse.OCR) }
                                        ?.let { if (ocr.resolver == null) it else it.copy(reasoningEffort = ocr.reasoning, useActionReasoningDefault = false) }
                                        ?: return@perform "Choose an OCR provider and allow Image text recognition in Models & providers."
                                    val picked = crop
                                    val input = withContext(Dispatchers.IO) { ocrImage(current.bitmap, picked) }
                                    val output = ActionCloud.textTransformation(connection, "Read the selected image.",
                                        ocr.instructions(origin?.packageName),
                                        image = input) ?: return@perform "No result from the image model. Check that it supports images and retry."
                                    transcript = output
                                    if (output.isBlank()) "No readable text found." else null
                                } }) { Text("Extract text") }
                                OutlinedButton(onClick = {
                                    if (Build.VERSION.SDK_INT >= 29) perform {
                                        withContext(Dispatchers.IO) { saveToPhotos(current) }
                                        "Saved to Android Mods in Photos. Select it in your current conversation’s attachment picker."
                                    } else saveDocument.launch(imageName("jpg"))
                                }) { Text("Save for attachment") }
                            }
                        }
                        if (source == null || current == null) OutlinedButton(enabled = work == null, onClick = {
                            choose.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        }) { Text("Choose image") }
                        if (work != null) {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            TextButton(onClick = { work?.cancel() }) { Text("Cancel") }
                        }
                        status?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                        transcript?.takeIf(String::isNotBlank)?.let { text ->
                            HorizontalDivider()
                            SelectionContainer { Text(text) }
                            OverlayActionRow() {
                                TextButton(onClick = {
                                    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Image text", text))
                                    status = "Copied"
                                }) { Text("Copy") }
                                if (origin != null) TextButton(onClick = {
                                    if (ModsAccessibilityService.pasteImageToolText(origin, text)) closeTransientTask()
                                    else status = "The original app is unavailable. You can copy the text."
                                }) { Text("Paste") }
                                if (config?.obsidianEnabled == true) TextButton(onClick = {
                                    startActivity(Intent(this@ImageToolsActivity, ObsidianShareActivity::class.java)
                                        .setAction(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text))
                                }) { Text("File in Obsidian") }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun loadImage(uri: Uri): ImageSource? {
        val bitmap = if (Build.VERSION.SDK_INT >= 28) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val ratio = (2_200f / maxOf(info.size.width, info.size.height)).coerceAtMost(1f)
                decoder.setTargetSize((info.size.width * ratio).roundToInt().coerceAtLeast(1),
                    (info.size.height * ratio).roundToInt().coerceAtLeast(1))
            }
        } else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2_200) sample *= 2
            contentResolver.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
            }
        } ?: return null
        return ImageSource(uri, bitmap, contentResolver.getType(uri))
    }

    @androidx.annotation.RequiresApi(29)
    private fun saveToPhotos(image: ImageSource) {
        val (extension, mime) = when (image.mime) {
            "image/png" -> "png" to "image/png"
            "image/webp" -> "webp" to "image/webp"
            else -> "jpg" to "image/jpeg"
        }
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, imageName(extension))
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Android Mods")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val destination = checkNotNull(contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
        try {
            writeImage(destination, image, original = image.mime == mime)
            val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
            check(contentResolver.update(destination, done, null, null) == 1)
        } catch (failure: Exception) {
            runCatching { contentResolver.delete(destination, null, null) }
            throw failure
        }
    }

    private fun writeImage(destination: Uri, image: ImageSource, original: Boolean) {
        checkNotNull(contentResolver.openOutputStream(destination)).use { output ->
            if (original) checkNotNull(contentResolver.openInputStream(image.uri)).use { it.copyTo(output) }
            else check(image.bitmap.compress(Bitmap.CompressFormat.JPEG, 95, output))
        }
    }

    private fun imageName(extension: String) = "Android-Mods-${System.currentTimeMillis()}.$extension"

    private data class ImageSource(val uri: Uri, val bitmap: Bitmap, val mime: String?)

    companion object {
        private const val ORIGIN_APP = "origin_app"
        private const val ORIGIN_WINDOW = "origin_window"

        fun open(context: Context, origin: Destination?, uri: Uri? = null) {
            try {
                context.startActivity(Intent(context, ImageToolsActivity::class.java).setData(uri)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(ORIGIN_APP, origin?.packageName).putExtra(ORIGIN_WINDOW, origin?.windowId ?: -1))
            } catch (_: RuntimeException) {
                Toast.makeText(context, "Image tools couldn’t open.", Toast.LENGTH_SHORT).show()
            }
        }
    }
}

private fun ocrImage(bitmap: Bitmap, crop: Rect?): ActionImage {
    val selected = if (crop == null) bitmap else {
        val x = (crop.left * bitmap.width).roundToInt().coerceIn(0, bitmap.width - 1)
        val y = (crop.top * bitmap.height).roundToInt().coerceIn(0, bitmap.height - 1)
        val right = (crop.right * bitmap.width).roundToInt().coerceIn(x + 1, bitmap.width)
        val bottom = (crop.bottom * bitmap.height).roundToInt().coerceIn(y + 1, bitmap.height)
        Bitmap.createBitmap(bitmap, x, y, right - x, bottom - y)
    }
    try {
        val output = ByteArrayOutputStream()
        check(selected.compress(Bitmap.CompressFormat.JPEG, 94, output))
        return ActionImage("data:image/jpeg;base64," +
            android.util.Base64.encodeToString(output.toByteArray(), android.util.Base64.NO_WRAP))
    } finally {
        if (selected !== bitmap) selected.recycle()
    }
}

@Composable
private fun CropPreview(bitmap: Bitmap, crop: Rect?, selecting: Boolean, changed: (Rect) -> Unit) {
    val accent = MaterialTheme.colorScheme.primary
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val ratio = bitmap.width.toFloat() / bitmap.height
        val width = maxWidth.coerceAtMost(340.dp * ratio)
        Box(Modifier.width(width).height(width / ratio)) {
            Image(bitmap.asImageBitmap(), contentDescription = "Selected image", modifier = Modifier.matchParentSize())
            Canvas(Modifier.matchParentSize().then(if (selecting) Modifier.pointerInput(bitmap) {
                var start = Offset.Zero
                var end = Offset.Zero
                fun fitted(point: Offset) = Offset((point.x / size.width).coerceIn(0f, 1f), (point.y / size.height).coerceIn(0f, 1f))
                detectDragGestures(onDragStart = { start = fitted(it); end = start }) { change, _ ->
                    change.consume()
                    end = fitted(change.position)
                    if (abs(end.x - start.x) > 0.015f && abs(end.y - start.y) > 0.015f) {
                        changed(Rect(minOf(start.x, end.x), minOf(start.y, end.y), maxOf(start.x, end.x), maxOf(start.y, end.y)))
                    }
                }
            } else Modifier)) {
                crop?.let {
                    val topLeft = Offset(it.left * size.width, it.top * size.height)
                    val area = Size(it.width * size.width, it.height * size.height)
                    drawRect(Color.Black.copy(alpha = 0.15f), topLeft, area)
                    drawRect(accent, topLeft, area, style = Stroke(2.dp.toPx()))
                }
            }
        }
    }
}
