package com.doview.androidmods.quickactions

import android.accessibilityservice.AccessibilityService
import android.app.Dialog
import android.app.KeyguardManager
import android.content.ClipboardManager
import android.content.Intent
import com.doview.androidmods.obsidian.*
import android.content.ClipData
import android.text.InputType
import android.widget.EditText
import androidx.core.widget.doAfterTextChanged
import com.doview.androidmods.dictation.ImagePicker
import com.doview.androidmods.platform.ModsAccessibilityService
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.Window
import dev.patrickgold.florisboard.R
import android.view.ContextThemeWrapper
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.Toast
import com.doview.androidmods.mods
import com.doview.androidmods.ui.OverlayDesign
import com.doview.androidmods.remotesend.RemoteSendActivity
import com.doview.androidmods.platform.Composer
import com.doview.androidmods.platform.Destination
import com.doview.androidmods.platform.captureWindowJpeg
import com.doview.androidmods.platform.screenAllowed
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal class QuickActions(
    private val service: AccessibilityService,
    private val composer: Composer,
    private val scope: CoroutineScope,
    private val watchSession: () -> Unit,
) {
    private val history get() = service.mods.clipboardHistory
    private val clipboard get() = service.getSystemService(ClipboardManager::class.java)
    private var dialog: Dialog? = null
    private var dockPosition: QuickDockPosition? = null
    private var loading: Job? = null
    private var cancelSearchDictation: (() -> Unit)? = null

    val isOpen get() = dialog?.isShowing == true

    private fun allowed() = service.mods.config.value?.clipboardEnabled == true &&
        !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked && !composer.passwordFocused()

    fun show(origin: Destination?) {
        val config = service.mods.config.value ?: return
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked || composer.passwordFocused()) return
        val panel = QuickPanel(themedContext())
        val buttons = buildList {
            if (config.clipboardEnabled) add(panel.dockButton("Clipboard", R.drawable.mods_overlay_text) {
                showClipboard(origin)
            })
            if (config.clipboardEnabled) {
                add(panel.dockButton("Image Tools", R.drawable.mods_overlay_photo) { showImageTools(origin) })
                add(panel.dockButton("Quick Image Paste", R.drawable.mods_overlay_image) { showImagePaste(origin) })
            }
            if (config.obsidianEnabled && service.mods.nativeVaults.vaults.value.isNotEmpty())
                add(panel.dockButton("Obsidian", R.drawable.mods_icon_obsidian) { showVaults(origin) })
            if (config.routinesEnabled) add(panel.dockButton("Routines", R.drawable.mods_icon_routines) {
                close()
                service.startActivity(Intent(service, com.doview.androidmods.routines.QuickRoutinesActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            })
            if (config.remoteSendEnabled) add(panel.dockButton("Remote Send", R.drawable.mods_overlay_send) {
                close()
                RemoteSendActivity.open(service, fromQuickMenu = true)
            })
        }
        if (buttons.isEmpty()) return
        val handle = panel.dockHandle()
        showDialog(panel.dock(handle, buttons), panel, handle)
    }

    fun showClipboard(origin: Destination?, readCurrent: Boolean = true, initialQuery: String = "") {
        if (!allowed()) return
        val panel = QuickPanel(themedContext())
        val frame = panel.frame("Clipboard", back = { show(origin) }, close = ::close)
        val handle = panel.dockHandle()
        frame.addView(handle, 0, LinearLayout.LayoutParams(-1, panel.dp(28)))
        val search = EditText(themedContext()).apply {
            hint = "Filter history"
            inputType = InputType.TYPE_CLASS_TEXT
            isSingleLine = true
            setText(initialQuery)
        }
        val filter = panel.row()
        filter.addView(search, LinearLayout.LayoutParams(0, panel.dp(OverlayDesign.TouchTarget), 1f))
        filter.addView(panel.iconButton(R.drawable.mods_icon_microphone, "Dictate filter", accented = true) {
            cancelSearchDictation?.invoke()
            cancelSearchDictation = ModsAccessibilityService.captureText { value ->
                cancelSearchDictation = null
                if (value != null && dialog?.isShowing == true) search.setText(value)
            }
            if (cancelSearchDictation == null) notice("Dictation is unavailable.")
        }, LinearLayout.LayoutParams(panel.dp(OverlayDesign.TouchTarget), panel.dp(OverlayDesign.TouchTarget)).apply { marginStart = panel.dp(OverlayDesign.ActionGap) })
        frame.addView(filter, LinearLayout.LayoutParams(-1, -2).apply {
            bottomMargin = panel.dp(OverlayDesign.ActionGap)
        })
        frame.isFocusableInTouchMode = true
        frame.requestFocus()
        val content = panel.column()
        frame.addView(panel.scroll(content))
        val window = showDialog(frame, panel, handle, width = 300, keyboard = true) ?: return
        var queryJob: Job? = null
        fun render(query: String, offset: Int = 0) {
            queryJob?.cancel()
            queryJob = scope.launch {
                try {
                    val saved = history.items(query, limit = 31, offset = offset)
                    if (dialog !== window) return@launch
                    content.removeAllViews()
                    if (saved.isEmpty()) content.addView(panel.note("No matching clips"))
                    for (item in saved.take(30)) {
                        val icon = if (item.text != null) R.drawable.mods_overlay_text else R.drawable.mods_overlay_image
                        val thumbnail = panel.addCard(content, item.preview, icon, compact = true) {
                            showItem(origin, item, query)
                        }
                        history.imageFile(item)?.let { file ->
                            val bitmap = withContext(Dispatchers.IO) { thumbnail(file) }
                            if (dialog === window && bitmap != null) {
                                thumbnail.clearColorFilter()
                                thumbnail.imageTintList = null
                                thumbnail.setPadding(0, 0, 0, 0)
                                thumbnail.setImageBitmap(bitmap)
                            }
                        }
                    }
                    if (offset > 0) panel.addStackAction(content, panel.action("Previous results") { render(query, (offset - 30).coerceAtLeast(0)) })
                    if (saved.size > 30) panel.addStackAction(content, panel.action("Next results") { render(query, offset + 30) })

                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) { if (dialog === window) notice("Clipboard history couldn’t open.") }
            }
        }
        window.window?.decorView?.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) = Unit
            override fun onViewDetachedFromWindow(view: View) { queryJob?.cancel() }
        })
        search.doAfterTextChanged { render(it.toString()) }
        loading = scope.launch {
            if (readCurrent) {
                withTimeoutOrNull(500) {
                    while (window.window?.decorView?.hasWindowFocus() != true) delay(16)
                }
                if (dialog === window && allowed() && window.window?.decorView?.hasWindowFocus() == true) {
                    runCatching { if (service.screenAllowed()) clipboard.primaryClip else null }.getOrNull()?.let {
                        try { history.capture(it, origin?.packageName) }
                        catch (failure: CancellationException) { throw failure }
                        catch (_: Exception) { notice("Clipboard item couldn’t be saved.") }
                    }
                }
            }
            if (dialog === window) {
                render(search.text.toString())
                history.revisions.drop(1).collect { render(search.text.toString()) }
            }
        }
    }

    private fun thumbnail(file: File, limit: Int = 96): android.graphics.Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > limit) sample *= 2
        return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    private fun showVaults(origin: Destination?) {
        val client = service.mods.nativeVaults
        val panel = QuickPanel(themedContext())
        val frame = panel.frame("Obsidian", back = { show(origin) }, close = ::close)
        val list = panel.column()
        panel.addStackAction(list, panel.action("Manage vaults") { close(); service.startActivity(vaultIntent(service)) })
        panel.addStackAction(list, panel.action("Sync all") { close(); client.manual() })
        for (item in client.vaults.value.filter { it.time > 0 }) {
            panel.addStackAction(list, panel.action("Open ${item.name}") { close(); openVault(service, item) })
            panel.addStackAction(list, panel.action("Sync ${item.name}") { close(); client.manual(item) })
        }
        frame.addView(android.widget.ScrollView(frame.context).apply { addView(list) },
            android.widget.LinearLayout.LayoutParams(-1, -2, 1f))
        showDialog(frame, panel, width = 270)
    }

    private fun showImageTools(origin: Destination?) {
        if (!allowed()) return
        val panel = QuickPanel(themedContext())
        val frame = panel.frame("Image Tools", back = { show(origin) }, close = ::close)
        val handle = panel.dockHandle()
        frame.addView(handle, 0, LinearLayout.LayoutParams(-1, panel.dp(28)))
        panel.addStackAction(frame, panel.action("Choose image") { close(); ImageToolsActivity.open(service, origin) })
        if (origin != null && Build.VERSION.SDK_INT >= 34) {
            panel.addStackAction(frame, panel.action("OCR current screen") { captureImage(origin) })
        }
        showDialog(frame, panel, handle, width = 270)
    }

    internal fun showImagePaste(origin: Destination?) {
        if (!allowed()) return
        if (origin == null) { notice("Open an editor before pasting an image."); return }
        val panel = QuickPanel(themedContext())
        val browse = panel.iconButton(R.drawable.mods_overlay_image, "Browse photos", accented = true) {
            close()
            QuickPhotoPasteActivity.open(service, origin)
        }
        val frame = panel.frame("Images", back = { show(origin) }, close = ::close, extra = browse)
        val handle = panel.dockHandle()
        frame.addView(handle, 0, LinearLayout.LayoutParams(-1, panel.dp(28)))
        val content = panel.column()
        frame.addView(panel.scroll(content))
        val window = showDialog(frame, panel, handle, width = 300) ?: return
        loading = scope.launch {
            withTimeoutOrNull(500) {
                while (window.window?.decorView?.hasWindowFocus() != true) delay(16)
            }
            if (dialog !== window || !allowed()) return@launch
            val current = runCatching { if (service.screenAllowed()) clipboard.primaryClip else null }.getOrNull()
                ?.takeIf { clip -> (0 until clip.itemCount).any { clip.getItemAt(it).uri != null } }
            current?.let { runCatching { history.capture(it, origin.packageName) } }
            val savedImages = history.items(imagesOnly = true, limit = 30)
            val fromClipboard = savedImages.mapNotNull { item ->
                history.clip(item)?.let { ImageTile(it, item.copiedAt, item) }
            }
            val fromMedia = ImagePicker(service).recentMedia(60).map { ImageTile(it.clip, it.addedAt) }
            val images = (fromClipboard + fromMedia).sortedByDescending { it.time }
                .distinctBy { it.clip.getItemAt(0).uri }.take(60)
            if (dialog !== window) return@launch
            val dateFormat = java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT)
            val tiles = images.map { image ->
                val label = if (image.saved == null) "Photo" else "Clipboard image"
                val description = if (image.time > 0) "$label, ${dateFormat.format(java.util.Date(image.time))}" else label
                panel.imageTile(description) {
                    val saved = image.saved
                    if (saved == null) {
                        close()
                        pasteImage(origin, image.clip)
                    } else openSavedClip(saved) { pasteImage(origin, it) }
                }
            }
            tiles.chunked(3).forEach { panel.addImageRow(content, it) }
            for ((image, tile) in images.zip(tiles)) {
                if (dialog !== window) return@launch
                val uri = image.clip.getItemAt(0).uri ?: continue
                val bitmap = withContext(Dispatchers.IO) {
                    val file = image.saved?.let(history::imageFile)
                    if (file != null) thumbnail(file, 224)
                    else if (Build.VERSION.SDK_INT >= 29) runCatching {
                        service.contentResolver.loadThumbnail(uri, android.util.Size(224, 224), null)
                    }.getOrNull() else null
                }
                if (bitmap != null && dialog === window) {
                    tile.imageTintList = null
                    tile.setImageBitmap(bitmap)
                }
            }
            if (content.childCount == 0) content.addView(panel.note("No images available."))
        }
    }

    private data class ImageTile(val clip: ClipData, val time: Long, val saved: ClipboardItem? = null)

    internal fun pasteImage(origin: Destination, clip: ClipData) {
        scope.launch {
            val restored = withTimeoutOrNull(900) {
                while (composer.destination() != origin) delay(20)
                true
            } == true
            if (!restored || !allowed() || !composer.pasteImage(origin, clip) { _, _ -> }) {
                notice("The original editor couldn’t paste this image.")
            }
        }
    }

    private fun showItem(origin: Destination?, item: ClipboardItem, query: String) {
        if (!allowed()) return
        val panel = QuickPanel(themedContext())
        val frame = panel.frame(if (item.text != null) "Saved text" else "Saved image",
            back = { showClipboard(origin, false, query) }, close = ::close)
        val content = panel.column()
        if (item.text != null) content.addView(panel.preview(item.text))
        val handle = panel.dockHandle()
        frame.addView(handle, 0, LinearLayout.LayoutParams(-1, panel.dp(28)))
        val image = history.imageFile(item)?.let { panel.imagePreview().also(content::addView) }
        frame.addView(panel.scroll(content))
        val copy = panel.action("Copy", primary = origin == null) { useItem(origin, item, paste = false) }
        if (origin != null) {
            val paste = panel.action("Paste", primary = true) { useItem(origin, item, paste = true) }
            panel.addActions(frame, copy, paste)
        } else panel.addActions(frame, copy)
        panel.addActions(frame,
            panel.action(if (item.pinned) "Unpin" else "Pin") { updateHistory(origin) { history.togglePin(item.id) } },
            panel.action("Delete", destructive = true) { updateHistory(origin) { history.delete(item.id) } },
        )
        if (service.mods.config.value?.remoteSendEnabled == true) panel.addActions(frame, panel.action("Remote Send") {
            openSavedClip(item) { RemoteSendActivity.fromClipboard(service, it) }
        })
        if (image != null) panel.addActions(frame, panel.action("Image Tools") {
            openSavedClip(item) { clip -> ImageToolsActivity.open(service, origin, clip.getItemAt(0).uri) }
        })
        val window = showDialog(frame, panel, handle, width = 300) ?: return
        if (image != null) loading = scope.launch {
            val bitmap = withContext(Dispatchers.IO) {
                val file = history.imageFile(item) ?: return@withContext null
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.path, options)
                var sample = 1
                while (maxOf(options.outWidth, options.outHeight) / sample > 480) sample *= 2
                BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            }
            if (dialog === window) image.setImageBitmap(bitmap)
        }
    }

    private fun captureImage(origin: Destination) {
        if (!allowed()) return
        close()
        scope.launch {
            val image = captureWindowJpeg(service, origin, maxEdge = 2_200, maxBytes = 2_000_000, quality = 90)
            if (image == null || !allowed() || composer.destination() != origin) {
                notice("This app’s screenshot is unavailable.")
                return@launch
            }
            val uri = withContext(Dispatchers.IO) {
                runCatching {
                    val directory = File(service.cacheDir, "mods-image-tools").apply { mkdirs() }
                    directory.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 60 * 60 * 1000 }
                        ?.forEach { it.delete() }
                    val file = File.createTempFile("capture-", ".jpg", directory).apply { writeBytes(image) }
                    FileProvider.getUriForFile(service, "${service.packageName}.media_file_provider", file)
                }.getOrNull()
            }
            if (uri == null) notice("Couldn’t open the screenshot.")
            else if (allowed() && composer.destination() == origin) ImageToolsActivity.open(service, origin, uri)
        }
    }

    private fun updateHistory(origin: Destination?, update: suspend () -> Unit) {
        close()
        scope.launch {
            try { update() }
            catch (failure: CancellationException) { throw failure }
            catch (_: Exception) { notice("Clipboard history couldn’t be updated.") }
            showClipboard(origin, readCurrent = false)
        }
    }

    private fun openSavedClip(item: ClipboardItem, open: (ClipData) -> Unit) {
        val currentDialog = dialog
        scope.launch {
            val clip = if (history.available(item)) history.clip(item) else null
            if (!allowed() || currentDialog !== dialog) return@launch
            if (clip == null) notice("This item is no longer available.")
            else {
                close()
                open(clip)
            }
        }
    }

    private fun useItem(origin: Destination?, item: ClipboardItem, paste: Boolean) {
        if (!allowed()) return
        val currentDialog = dialog
        scope.launch {
            val clip = if (history.available(item)) history.clip(item) else null
            if (!allowed() || currentDialog !== dialog) return@launch
            if (clip == null) {
                notice("This item is no longer available.")
                return@launch
            }
            if (!paste) {
                clipboard.setPrimaryClip(clip)
                notice("Copied")
                close()
                return@launch
            }
            close()
            if (origin == null || withTimeoutOrNull(500) {
                    while (composer.destination() != origin) delay(16)
                    true
                } != true || !allowed()) {
                notice("The original app is no longer active.")
                return@launch
            }
            val inserted = if (item.text != null) composer.pasteText(origin, item.text) { _, _ -> }
            else composer.pasteImage(origin, clip) { _, _ -> }
            if (!inserted) notice("This app couldn’t paste the item.")
        }
    }

    private fun themedContext(): ContextThemeWrapper {
        val night = service.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val theme = if (night == Configuration.UI_MODE_NIGHT_YES) android.R.style.Theme_Material_Dialog_Alert
        else android.R.style.Theme_Material_Light_Dialog_Alert
        return ContextThemeWrapper(service, theme)
    }

    private fun showDialog(frame: LinearLayout, panel: QuickPanel, handle: View? = null, width: Int = 108, keyboard: Boolean = false): Dialog? {
        close()
        if (!service.screenAllowed()) return null
        return runCatching {
            val next = Dialog(themedContext())
            next.requestWindowFeature(Window.FEATURE_NO_TITLE)
            next.setContentView(frame)
            next.setCanceledOnTouchOutside(true)
            next.window?.apply {
                setType(WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
                setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
                addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                if (!keyboard) addFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
                else setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
                setDimAmount(if (handle != null) .16f else .28f)
                if (handle == null) {
                    setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
                    attributes = attributes.apply {
                        y = panel.dp(12)
                        this.width = minOf(panel.dp(420), service.resources.displayMetrics.widthPixels - panel.dp(28))
                        height = WindowManager.LayoutParams.WRAP_CONTENT
                    }
                }
            }
            val position = handle?.let { QuickDockPosition(service, requireNotNull(next.window), frame, it, width) }
            position?.restore()
            next.setOnDismissListener {
                if (dialog === next) {
                    cancelSearchDictation?.invoke()
                    cancelSearchDictation = null
                    dialog = null
                    dockPosition = null
                    loading?.cancel()
                    loading = null
                }
            }
            next.show()
            dialog = next
            dockPosition = position
            watchSession()
            next
        }.getOrElse { notice("Quick Actions couldn’t open."); null }
    }

    fun repositionDock() { dockPosition?.restore() }

    fun close() {
        cancelSearchDictation?.invoke()
        cancelSearchDictation = null
        loading?.cancel()
        loading = null
        val old = dialog
        dialog = null
        dockPosition = null
        old?.dismiss()
    }

    private fun notice(value: String) = Toast.makeText(service, value, Toast.LENGTH_SHORT).show()
}
