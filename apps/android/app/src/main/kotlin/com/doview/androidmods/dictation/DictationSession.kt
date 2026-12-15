package com.doview.androidmods.dictation

import com.doview.androidmods.settings.ProviderUse
import com.doview.androidmods.platform.screenAllowed
import com.doview.androidmods.platform.livePhoneRdp
import com.doview.androidmods.platform.pasteInRdp
import com.doview.androidmods.platform.RdpInput
import com.doview.androidmods.core.remotesend.rdpFallback
import com.doview.androidmods.core.remotesend.RdpFallback
import com.doview.androidmods.core.remotesend.RdpDestination
import com.doview.androidmods.core.remotesend.WINDOWS_APP
import android.Manifest
import android.accessibilityservice.AccessibilityService
import com.doview.androidmods.core.remotesend.HomeRoute
import com.doview.androidmods.remotesend.HomeDelivery
import com.doview.androidmods.remotesend.HomeResult
import android.content.ClipData
import android.content.ContentResolver
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.view.Surface
import android.view.WindowManager
import android.widget.Toast
import com.doview.androidmods.actions.ActionIntegrations
import com.doview.androidmods.actions.ActionImage
import com.doview.androidmods.actions.captureActionWindow
import com.doview.androidmods.actions.ActionPrefix
import com.doview.androidmods.actions.ActionProgress
import com.doview.androidmods.actions.ActionProgress.State.*
import com.doview.androidmods.actions.ActionCloud
import com.doview.androidmods.actions.ActionResolverUnavailable
import com.doview.androidmods.core.CleanupMode
import com.doview.androidmods.actions.ActionRoute
import com.doview.androidmods.actions.ActionRouter
import com.doview.androidmods.actions.ActionWebSearchUnavailable
import com.doview.androidmods.actions.DecisionHistory
import com.doview.androidmods.actions.ResolvedSpeech
import com.doview.androidmods.actions.SpokenRequest
import com.doview.androidmods.actions.isAssistantChat
import com.doview.androidmods.actions.readActionImage
import com.doview.androidmods.actions.writeActionAudio
import com.doview.androidmods.core.ActionDomain
import com.doview.androidmods.core.CommandPhrases
import com.doview.androidmods.core.DictationSettings
import com.doview.androidmods.core.InstantAction
import com.doview.androidmods.core.InstantActionsSettings
import com.doview.androidmods.history.DictationRunTrace
import com.doview.androidmods.history.ACTION_PHRASE
import com.doview.androidmods.platform.SelectionEditor
import com.doview.androidmods.platform.captureWindowJpeg
import com.doview.androidmods.history.AUTO_SEND_FAILED
import com.doview.androidmods.history.PASTE_FAILED
import com.doview.androidmods.history.FINAL_SPEECH
import com.doview.androidmods.history.FULL_RECORDING
import com.doview.androidmods.history.OPENING_AUDIO
import com.doview.androidmods.history.VOICE_REPLY
import com.doview.androidmods.history.recordTranscription
import com.doview.androidmods.settings.ProviderConfig
import com.doview.androidmods.mods
import com.doview.androidmods.platform.ImagePaste
import com.doview.androidmods.platform.Composer
import com.doview.androidmods.platform.Destination
import dev.patrickgold.florisboard.app.FlorisAppActivity
import dev.patrickgold.florisboard.dictate.overlay.OverlayRearCamera
import java.io.File
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal class RemoteDictationControls(
    val supportsKeys: Boolean,
    val paste: (ClipData, selectAll: Boolean) -> Unit,
    var selectAll: Boolean = false,
    var enter: Boolean = false,
)

internal class DictationSession(
    private val service: AccessibilityService,
    private val composer: Composer,
    private val scope: CoroutineScope,
    private val onActivityChanged: () -> Unit,
) {
    private val overlay = WaveOverlay(service)
    private val images = ImagePicker(service)
    private val transcriber by lazy(::Transcriber)
    private var capture: PcmCapture? = null
    private var request: Job? = null
    private var cameraJob: Job? = null
    private var imageJob: Job? = null
    private var reviewAttachment = false
    private var textJob: Job? = null
    private var selectionJob: Job? = null
    private val selectionEditor = SelectionEditor(service, composer)
    private var rewriteTarget: SelectionEditor.Snapshot? = null
    private var selectedDraft: Composer.SelectedDraft? = null
    private var textHistory: Deferred<List<String>>? = null
    private var textChoices: List<String>? = null
    private var nextText = 0
    private var imageCycles = ImageCycles<ClipData>()
    private var initialClipboardImage: Deferred<ClipData?>? = null
    private val imageSources get() = DockImageSource.builtIns + service.mods.imageFolders.sources.value
    private fun mainImageSource() = imageCycles.mainSource(settings().imageButtonSource, imageSources)
    private var imageObservation: ContentObserver? = null
    private var imageRefresh: Job? = null
    private var retained: Recording? = null
    private var destination: Destination? = null
    private var generation = 0
    private var foregroundType = 0
    private var failedStored = false
    private var opened = false
    private var textCapture: ((String?) -> Unit)? = null
    private var fullTextCapture = false
    private var remoteControls: RemoteDictationControls? = null
    private var stopping = false
    private var autoSendOverride: Boolean? = null
    private var autoSendChanged = false
    private var routingAtStart = disabledActionSettings
    private var actionPrefix: ActionPrefix? = null
    private var actionScreen: Deferred<ActionImage?>? = null
    private var actionHistory: Deferred<DecisionHistory?>? = null
    private var dictationStream: ActionPrefix? = null
    private var actionModelId = InstantActionsSettings.LIVE_MODEL
    private var replyStream: ActionPrefix? = null
    private var actionTurn: ActionTurn? = null
    private var actionQuestion: String? = null
    private var capturingReply = false
    private var runTrace: DictationRunTrace? = null
    private var failedHistoryId: Long? = null
    private var verboseOverlay = false
    private var transcriptionProgress = Any()
    private var replyProgress = Any()
    private var clarificationProgress: Any? = null

    private fun trace(name: String, detail: String? = null) {
        runTrace?.step(name, detail)
        if (!verboseOverlay) return
        when (name) {
            "Microphone started" -> progressStep("recording", "Recording", RUNNING)
            "Recording captured" -> progressStep("recording", "Recording complete", DONE)
            "Opening audio captured", "Instant Actions file submitted" -> progressStep("opening", "Transcribing opening speech", RUNNING)
            "Opening transcript ready" -> progressStep("opening", "Opening transcript ready", DONE)
            "No live opening transcript", "Realtime stopped" -> progressStep("opening", "Opening speech unavailable", FAILED)
            "Switched to file transcription" -> progressStep(transcriptionProgress, "Using file transcription", RUNNING)
            "File submitted" -> progressStep(transcriptionProgress, "Transcribing · ${detail.orEmpty().substringBefore(" · ")}", RUNNING)
            "Transcription failed" -> progressStep(transcriptionProgress, "Transcription failed", FAILED)
            "Opening decision reused" -> progressStep("reuse", "Used opening decision", DONE)
            "Exact device command" -> progressStep("dispatch", "Running local command", RUNNING)
            "Action selected" -> progressStep("dispatch", InstantAction.entries.firstOrNull { it.id == detail }?.title ?: "Running action", RUNNING)
            "Reply microphone started" -> progressStep(replyProgress, "Recording reply", RUNNING)
            "Reply recorded" -> progressStep(replyProgress, "Transcribing reply", RUNNING)
            "Voice reply unavailable", "Reply microphone failed" -> progressStep(replyProgress, "Reply unavailable", FAILED)
        }
    }

    private fun progressStep(id: Any, label: String, state: ActionProgress.State) {
        if (verboseOverlay) overlay.progressStep(ActionProgress(id, label, state))
    }

    private fun observeProgress(id: Int): ((ActionProgress) -> Unit)? = if (verboseOverlay) { event ->
        scope.launch(Dispatchers.Main.immediate) {
            if (generation == id && opened) overlay.progressStep(event)
        }
    } else null

    private fun outcome(value: String) { runTrace?.outcome = value }

    private fun takeRun() = runTrace?.snapshot()?.copy(entryId = failedHistoryId).also {
        runTrace = null
        failedHistoryId = null
    }

    private data class ActionTurn(
        val speech: SpokenRequest, val route: ActionRoute, val router: ActionRouter,
        val recording: Recording, val historySettings: DictationSettings, val originalTranscript: String,
    )

    val recording get() = capture != null || (opened && foregroundType != 0 && !stopping)

    val runId get() = generation.takeIf { opened }

    fun abandonShortcutRecording(id: Int): Boolean {
        if (runId != id || !recording || stopping) return false
        runTrace = null
        cancel(animated = false)
        return true
    }

    private fun settings() = service.mods.config.value?.dictation ?: DictationSettings(enabled = false)

    var followingHome = false
        private set
    private var phoneRdp: Destination? = null
    private var rdpChoice: RdpDestination? = null
    private val useKeyboard get() = rdpChoice?.keyboard == true
    private var boundPc: Deferred<Pair<String, String>?>? = null
    private var pcName = "Paired PC"
    private var homeEnter = true
    private var permitsEnter = true
    private var homeDetection: Deferred<HomeRoute>? = null
    private var homeDelivery: HomeDelivery? = null
    private var homeTranscript: String? = null
    private var retryHome: (() -> Unit)? = null

    fun toggle(allowFallback: Boolean = false, home: Destination? = null): Boolean {
        if (recording) {
            stop()
        } else if (opened) {
            if (request?.isActive != true) {
                if (homeTranscript != null) retryHome?.invoke()
                else if (actionQuestion != null) startActionReply()
                else if (actionTurn == null && retained != null) retry()
            }
        } else {
            return start(allowFallback, home = home)
        }
        return true
    }

    fun captureText(
        fullText: Boolean = false,
        remote: RemoteDictationControls? = null,
        result: (String?) -> Unit,
    ): (() -> Unit)? {
        if (opened || !start(allowFallback = false, onText = result, remote = remote) || !opened) return null
        fullTextCapture = fullText
        val id = generation
        return { if (generation == id && textCapture != null) cancel() }
    }

    fun stopFullTextCapture() {
        if (fullTextCapture && textCapture != null && recording) stop()
    }

    private fun start(
        allowFallback: Boolean,
        home: Destination? = null,
        onText: ((String?) -> Unit)? = null,
        remote: RemoteDictationControls? = null,
    ): Boolean {
        val settings = settings()
        if (!settings.enabled || composer.passwordFocused()) return true
        if (service.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            notice("Allow microphone access in Android Mods")
            return true
        }
        if (!promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)) {
            if (!allowFallback) notice("Android did not allow microphone capture")
            return false
        }
        val id = ++generation
        opened = true
        textCapture = onText
        remoteControls = remote
        fullTextCapture = false
        stopping = false
        failedStored = false
        imageCycles = ImageCycles()
        reviewAttachment = false
        followingHome = home != null
        homeEnter = true
        permitsEnter = true
        destination = home ?: if (onText == null) composer.destination()?.takeUnless { it.packageName == service.packageName } else null
        phoneRdp = destination?.takeIf { it.packageName == WINDOWS_APP && (home != null || composer.livePhoneRdp(it)) }
        rdpChoice = phoneRdp?.let { RdpDestination(followingHome) }
        val actionsSettings = if (onText == null && home == null) service.mods.config.value?.instantActions else null
        verboseOverlay = actionsSettings?.verboseOverlay == true
        clarificationProgress = null
        routingAtStart = actionsSettings ?: disabledActionSettings
        rewriteTarget = if (routingAtStart.allows(InstantAction.REWRITE_SELECTION)) selectionEditor.capture(destination) else null
        val routeActions = routingAtStart.enabled && !routingAtStart.requiresPhrase(isAssistantChat(destination?.packageName))
        if (onText == null && settings.history) runTrace = DictationRunTrace(destination?.packageName, instantAction = routingAtStart.enabled)
        trace("Dictation started", destination?.packageName ?: "No destination app")
        val capture = if (actionsSettings?.let { it.screenContext && InstantAction.entries.any(it::allows) } == true) {
            val origin = destination?.takeIf { composer.appWindow()?.id == it.windowId }
            scope.async(start = if (routeActions) CoroutineStart.UNDISPATCHED else CoroutineStart.LAZY) {
                captureActionWindow(service, origin).also {
                    if (generation == id && opened) trace(if (it == null) "Window screenshot unavailable" else "Window screenshot captured")
                }
            }
        } else null
        actionScreen = capture
        autoSendOverride = destination?.packageName?.takeIf { settings.autoSendSeconds > 0 }
            ?.let(service.mods.settings::autoSendOverride)
        val actions = WaveOverlay.Actions(
            settings = ::openSettings, stop = ::stop, cancel = { cancel() },
            photo = { photo(false) }, preview = { photo(true) }, image = { image(mainImageSource()) }, imageFrom = ::image,
            menuSources = { imageSources.filter { it.id !in settings().hiddenImageSources } },
            onImageMenuOpened = { refreshImages(menu = true) }, text = ::pasteText, selectAll = ::selectAll,
            send = ::toggleSend, retry = ::retry,
        )
        val popupShown = overlay.show(
            style = settings.popupStyle,
            dockSizePercent = settings.dockSizePercent,
            showCloseButton = followingHome || settings.showCloseButton,
            actions = actions,
            anchor = composer.overlayAnchor(destination),
            verbose = verboseOverlay,
        )
        if (!popupShown) {
            cancel()
            return true
        }
        if (phoneRdp != null) {
            pcName = "Paired PC"
            showDestination()
            if (followingHome) {
                val lookup = scope.async(Dispatchers.IO) { HomeDelivery(service, true).boundPc() }
                boundPc = lookup
                scope.launch {
                    val pc = lookup.await() ?: return@launch
                    if (generation == id && opened && !stopping) {
                        pcName = pc.second.ifBlank { "Paired PC" }
                        showDestination()
                    }
                }
            }
        } else if (followingHome) overlay.actionHint("Follow PC")
        progressStep("recording", "Opening microphone", RUNNING)
        val minimizeKeyboard = if (settings.minimizeKeyboard && destination != null && destination?.packageName != WINDOWS_APP) scope.launch {
            // Let the transient launcher shortcut return control to the composer before sending Back.
            delay(150)
            if (generation == id && recording && rewriteTarget == null && selectedDraft == null && selectionJob?.isActive != true &&
                composer.dismissVisibleKeyboard(destination)
            ) {
                delay(180)
                if (opened && generation == id) repositionOverlay()
            }
        } else null
        updateSend()
        onActivityChanged()
        if (onText == null || remote != null) watchImages()
        if ((onText == null || remote != null) && settings.history) textHistory = scope.async {
            val latest = try {
                service.mods.history.recentTexts(TEXT_LIMIT).distinct()
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                emptyList()
            }
            if (opened && generation == id && textChoices == null) overlay.textStatus(latest.size, null)
            latest
        }
        val recentHistory = actionsSettings?.takeIf {
            it.sharesRecentHistory && InstantAction.entries.any(instantActionSettings()::allows)
        }
            ?.let { policy ->
                val savedTexts = textHistory
                scope.async(start = CoroutineStart.LAZY) {
                    minimizeKeyboard?.join()
                    captureDecisionHistory(policy, settings.imageLimit, savedTexts)
                }
            }
        actionHistory = recentHistory
        actionModelId = actionsSettings?.transcriptionModelId ?: InstantActionsSettings.LIVE_MODEL
        val selectedActionModel = actionModelId
        val actionTrace = runTrace?.takeIf { it.instantAction }
        val fileActions = routeActions && selectedActionModel != InstantActionsSettings.LIVE_MODEL
        val observe: ((String, String?) -> Unit)? = if (runTrace != null || verboseOverlay) {
            { name, detail -> if (generation == id && opened) trace(name, detail) }
        } else null
        val showHint: (String?) -> Unit = { title ->
            if (generation == id && opened && actionTurn == null && !stopping && phoneRdp == null) overlay.actionHint(title)
        }
        trace("Transcription mode", if (settings.liveTranscription) "Live with file fallback" else "File transcription")
        if (routeActions) trace("Instant Actions enabled", if (fileActions) "Opening audio sent as a file" else "Live opening audio")
        if (fileActions) {
            actionPrefix = ActionPrefix(
                scope, ::actionProvider, settings.language, settings.vocabulary, keepFullTranscript = false, routeActions = true,
                inAssistantChat = isAssistantChat(destination?.packageName),
                fileTranscription = { audio ->
                    val model = actionFileProvider(settings, selectedActionModel)
                    withContext(Dispatchers.Main.immediate) {
                        observe?.invoke("Instant Actions file submitted", model.model)
                    }
                    val file = File.createTempFile("mods-instant-action-", ".wav", service.cacheDir)
                    try {
                        writeActionAudio(file, audio)
                        actionTrace.recordTranscription(OPENING_AUDIO, model, audio.size * 1000L / 16_000) {
                            transcriber.transcribe(model, file, settings)
                        }
                    } finally {
                        file.delete()
                    }
                },
                observe = observe, trace = actionTrace, screenImage = { screenForRouting(capture) },
                actionSettings = ::instantActionSettings, observeProgress = observeProgress(id), preview = showHint,
                recentHistory = { historyForRouting(recentHistory) },
            )
        }
        val liveActions = routeActions && !fileActions
        if (liveActions || settings.liveTranscription) {
            val stream = ActionPrefix(scope, { liveProvider(liveActions, settings.liveTranscription) }, settings.language, settings.vocabulary,
                keepFullTranscript = settings.liveTranscription, routeActions = liveActions, inAssistantChat = isAssistantChat(destination?.packageName),
                observe = observe, trace = actionTrace, screenImage = { screenForRouting(capture) },
                actionSettings = ::instantActionSettings, observeProgress = observeProgress(id), preview = showHint,
                recentHistory = { historyForRouting(recentHistory) },
            )
            if (liveActions) actionPrefix = stream
            if (settings.liveTranscription) dictationStream = stream
        }
        beginCapture(id)
        if (routeActions) recentHistory?.start()
        return true
    }

    private fun beginCapture(id: Int) {
        val reply = capturingReply
        val streams = if (reply) listOfNotNull(replyStream) else listOfNotNull(actionPrefix, dictationStream).distinct()
        val onAudio: ((ShortArray, Int) -> Unit)? = when (streams.size) {
            0 -> null
            1 -> streams.first()::offer
            else -> { samples, count -> streams.forEach { it.offer(samples, count) } }
        }
        request = scope.launch {
            try {
                val input = PcmCapture.start(service, service.mods.appScope, onAudio) { amplitude ->
                    service.mods.appScope.launch {
                        if (generation == id && opened && !stopping) overlay.update(amplitude)
                    }
                }
                if (generation != id || !opened) {
                    delete(input.finish().file)
                    return@launch
                }
                capture = input
                trace(if (reply) "Reply microphone started" else "Microphone started")
                if (stopping) {
                    capture = null
                    complete(id, input, reply)
                }
            } catch (failure: Throwable) {
                if (failure is CancellationException) throw failure
                if (generation == id) {
                    if (reply) trace("Reply microphone failed")
                    else {
                        trace("Microphone capture failed")
                        outcome("Microphone failed")
                    }
                    if (reply) restoreActionQuestion() else cancel()
                    notice("Microphone capture failed")
                }
            }
        }
    }

    fun stop() {
        if (!opened || stopping) return
        stopping = true
        trace(if (capturingReply) "Reply stop requested" else "Stop requested")
        cameraJob?.cancel()
        imageJob?.cancel()
        textJob?.cancel()
        overlay.processing()
        val input = capture ?: return
        capture = null
        val id = generation
        val reply = capturingReply
        rdpChoice?.lock()
        if (phoneRdp != null) showDestination()
        if (followingHome && !useKeyboard) detectHome(allowSearch = true)
        request = scope.launch { complete(id, input, reply) }
    }

    private suspend fun complete(id: Int, input: PcmCapture, reply: Boolean) {
        val result = try {
            input.finish()
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            if (generation == id) {
                if (reply) trace("Could not finish the reply recording")
                else {
                    trace("Could not finish the recording")
                    outcome("Recording failed")
                }
                if (reply) restoreActionQuestion() else cancel()
                notice("Could not finish the recording")
            }
            return
        }
        if (generation != id || !opened) {
            delete(result.file)
            return
        }
        releaseForeground()
        onActivityChanged()
        trace(if (reply) "Reply recorded" else "Recording captured", "${result.durationMs} ms of audio")
        if (reply) {
            replyStream?.finishInput()
            completeActionReply(id, result)
            return
        }
        if (settings().skipSilence && result.quiet) {
            delete(result.file)
            trace("Silence detected")
            outcome("No speech")
            finish()
            notice("No speech detected")
            return
        }
        actionPrefix?.finishInput()
        dictationStream?.takeUnless { it === actionPrefix }?.finishInput()
        retained = result
        submit(id, result)
    }

    private fun retry() {
        val recording = retained ?: return
        if (request?.isActive == true || !opened) return
        val id = generation
        if (homeTranscript != null) return
        trace("Retry requested")
        request = scope.launch { submit(id, recording) }
    }

    private suspend fun actionProvider() = withContext(Dispatchers.IO) {
        service.mods.settings.readOpenAi(ProviderUse.ACTIONS)
    }

    private suspend fun liveProvider(actions: Boolean, dictation: Boolean) = withContext(Dispatchers.IO) {
        val store = service.mods.settings
        // A shared live transcription must be authorized for every consumer.
        if (actions && dictation && !store.readOpenAi(ProviderUse.DICTATION).ready) return@withContext ProviderConfig("", "", "")
        store.readOpenAi(if (actions) ProviderUse.ACTIONS else ProviderUse.DICTATION)
    }

    private suspend fun screenForRouting(capture: Deferred<ActionImage?>?): ActionImage? =
        if (service.mods.config.value?.instantActions?.let { it.screenContext && InstantAction.entries.any(it::allows) } == true) {
            capture?.await()
        } else null

    private suspend fun captureDecisionHistory(
        policy: InstantActionsSettings,
        dockImageLimit: Int,
        savedTexts: Deferred<List<String>>?,
    ): DecisionHistory? {
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked || composer.passwordFocused()) return null
        val clip = try {
            composer.withKeyboardPreserved { allowFocus ->
                if (allowFocus) overlay.primaryClip()?.takeIf { it.itemCount > 0 } else null
            }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: RuntimeException) {
            null
        }
        val sensitive = clip?.takeIf(ClipData::isSensitive)
        val eligible = clip.takeUnless { sensitive != null }
        val limit = policy.recentHistoryLimit
        val texts = if (policy.shareRecentText) {
            val current = eligible?.takeIf { it.description.hasMimeType("text/*") }?.getItemAt(0)?.text?.toString()
            val sensitiveText = sensitive?.getItemAt(0)?.text?.toString()?.trim()
            (listOfNotNull(current) + savedTexts?.await().orEmpty()).asSequence()
                .map(String::trim)
                .filter { it.isNotEmpty() && it != sensitiveText }
                .map { it.take(RECENT_CONTEXT_TEXT_LENGTH) }
                .distinct()
                .take(limit)
                .toList()
        } else emptyList()
        val recentImages = if (policy.shareRecentImages) {
            val current = eligible?.takeIf {
                it.description.hasMimeType("image/*") && it.getItemAt(0).uri?.scheme == ContentResolver.SCHEME_CONTENT
            }
            val sensitiveUri = sensitive?.getItemAt(0)?.uri
            images.choices(limit.coerceAtMost(dockImageLimit), current).mapNotNull { item ->
                val uri = item.getItemAt(0).uri?.takeUnless { it == sensitiveUri } ?: return@mapNotNull null
                try {
                    readActionImage(service, uri)
                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) {
                    null
                }
            }
        } else emptyList()
        return DecisionHistory(texts, recentImages).takeUnless { it.isEmpty }
    }

    private suspend fun historyForRouting(capture: Deferred<DecisionHistory?>?): DecisionHistory? {
        if (capture == null) return null
        val history = withTimeoutOrNull(RECENT_CONTEXT_WAIT_MS) { capture.await() }
        return history?.takeUnless { service.getSystemService(KeyguardManager::class.java).isKeyguardLocked }
    }

    private fun instantActionSettings(): InstantActionsSettings {
        val config = service.mods.config.value ?: return disabledActionSettings
        return if (config.obsidianEnabled) config.instantActions
        else config.instantActions.setGroupEnabled(ActionDomain.OBSIDIAN, false)
    }

    private suspend fun fileProvider(settings: DictationSettings) = withContext(Dispatchers.IO) {
        service.mods.settings.readFileProvider(settings)
    }

    private suspend fun actionFileProvider(settings: DictationSettings, modelId: String) = withContext(Dispatchers.IO) {
        checkNotNull(service.mods.settings.readFileModel(settings, modelId, ProviderUse.ACTIONS)) { "Choose an Instant Actions transcription model" }
    }

    private suspend fun submit(id: Int, recording: Recording) {
        overlay.processing()
        transcriptionProgress = Any()
        progressStep(transcriptionProgress, "Transcribing full recording", RUNNING)
        val settings = settings()
        val text = try {
            val live = dictationStream?.transcript()
            if (live != null) {
                trace("Live transcript ready", "gpt-live-transcribe · ${live.length} characters")
                live
            } else {
                if (settings.liveTranscription) trace("Switched to file transcription", "Live transcript unavailable")
                val provider = fileProvider(settings)
                trace("File submitted", listOfNotNull(provider.model, provider.endpoint.toHttpUrlOrNull()?.host).joinToString(" · "))
                runTrace.recordTranscription(FULL_RECORDING, provider, recording.durationMs) {
                    transcriber.transcribe(provider, recording.file, settings)
                }.also {
                    trace("File transcript ready", "${it.length} characters")
                }
            }
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            if (generation != id || !opened) return
            val reason = failure.message?.takeIf {
                it == "Transcription provider could not be reached" || TRANSCRIPTION_HTTP_ERROR.matches(it)
            }
            trace("Transcription failed", reason ?: failure.javaClass.simpleName)
            outcome("Transcription failed")
            overlay.failed()
            if (textCapture == null && settings.history && settings.saveAudio && !failedStored) {
                val saved = runCatching {
                    service.mods.history.prepare()
                    service.mods.history.save("Recording awaiting transcription", recording.file, failed = true)
                }.getOrNull()
                if (generation == id && opened && saved != null) {
                    failedStored = saved.audioSaved
                    failedHistoryId = saved.id
                }
            }
            return
        }
        if (generation != id || !opened) return
        textCapture?.let { result ->
            val limit = if (fullTextCapture) Int.MAX_VALUE else 500
            textCapture = null
            retained = null
            finish()
            delete(recording.file)
            result(text.trim().take(limit).takeIf(String::isNotBlank))
            return
        }
        if (followingHome) {
            homeTranscript = text
            deliverHome(id, text, recording)
            return
        }
        progressStep(transcriptionProgress, "Full transcript ready", DONE)
        val actions = service.mods.config.value?.instantActions
        val actionRouting = actions?.enabled == true && routingAtStart.enabled
        val input = if (actionRouting) routingAtStart.routingInput(text, isAssistantChat(destination?.packageName)) else null
        if (input != null) {
            runTrace?.speech(FINAL_SPEECH, "Full recording", text)
            if (input != text) trace(ACTION_PHRASE, routingAtStart.activationPhrase)
        }
        val literal = input?.let(CommandPhrases::literalText)
        if (literal != null) {
            trace("Literal dictation requested")
            insertAndFinish(id, literal, recording, settings)
            return
        }
        if (input != null && actions != null) {
            val router = try {
                val openAi = actionProvider()
                val capture = actionScreen
                val recentHistory = actionHistory
                ActionRouter.from(openAi, trace = runTrace, screenImage = { screenForRouting(capture) },
                    actionSettings = ::instantActionSettings, observeProgress = observeProgress(id),
                    recentHistory = { historyForRouting(recentHistory) }, resolver = {
                    withContext(Dispatchers.IO) {
                        service.mods.settings.readActionResolver(actions.resolver)
                    }
                })
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                null
            }
            if (router == null) trace("Action provider unavailable", "OpenAI Decisions requires an OpenAI connection")
            if (routeSpeech(id, input, text, recording, settings, router)) return
        }
        cleanupAndInsert(id, text, recording, settings)
    }

    private fun detectHome(allowSearch: Boolean) {
        val rdp = phoneRdp
        homeDetection = scope.async(start = CoroutineStart.UNDISPATCHED) {
            val pair = boundPc?.await()
            if (rdp != null && pair == null) return@async HomeRoute.Hold
            val delivery = HomeDelivery(service, rdp != null, pair?.first)
            homeDelivery = delivery
            val detected = if (rdp != null && !composer.livePhoneRdp(rdp)) HomeRoute.Hold
                else delivery.detect(allowSearch && rdp == null)
            detected.also { route ->
                if (opened && homeDelivery === delivery) {
                    when (route) {
                        is HomeRoute.Desktop -> {
                            permitsEnter = route.enter
                            if (rdp == null) overlay.actionHint(delivery.label(route))
                            overlay.autoSend(!reviewAttachment && homeEnter && route.enter)
                        }
                        HomeRoute.Search -> overlay.actionHint("Phone search")
                        HomeRoute.Hold -> if (rdp != null && delivery.offline) {
                            overlay.rdpDestination("RDP", "Keyboard", null)
                            overlay.autoSend(false)
                        } else overlay.actionHint("On phone")
                    }
                }
            }
        }
    }

    private suspend fun deliverHome(id: Int, text: String, recording: Recording) {
        val route = homeDetection?.await() ?: HomeRoute.Hold
        fun active() = opened && id == generation && settings().enabled &&
            service.mods.config.value?.remoteSendEnabled == true && !composer.passwordFocused() &&
            phoneRdp?.let { composer.livePhoneRdp(it) && homeDelivery?.stillBound() == true } != false &&
            service.getSystemService(android.os.PowerManager::class.java).isInteractive &&
            !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (!opened || generation != id) return
        if (route == HomeRoute.Search && active() && composer.destination() == destination) {
            followingHome = false
            homeTranscript = null
            updateSend()
            cleanupAndInsert(id, text, recording, settings())
            return
        }
        var result = HomeResult.RETRY
        if (route is HomeRoute.Desktop && active()) {
            result = requireNotNull(homeDelivery).deliver(route, text, { !reviewAttachment && homeEnter }, ::active)
            if (result == HomeResult.SENT) {
                archiveAndFinish(text, recording, settings())
                return
            }
        }
        if (!opened || generation != id) return
        offerPaste(id, text, recording, result, settings())
    }

    private fun offerPaste(
        id: Int, text: String, recording: Recording, result: HomeResult,
        history: DictationSettings, originalText: String? = null,
    ) {
        val rdp = phoneRdp
        fun active() = opened && id == generation && settings().enabled &&
            (useKeyboard || service.mods.config.value?.remoteSendEnabled == true) &&
            service.screenAllowed() && !composer.passwordFocused() &&
            service.getSystemService(android.os.PowerManager::class.java).isInteractive &&
            !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        fun done() = archiveAndFinish(text, recording, history, originalText)
        val fallback = rdpFallback(rdp != null && active(), result == HomeResult.RETRY, useKeyboard || homeDelivery?.offline == true)
        fun pasteHere(): Boolean {
            if (rdp == null || !active() || (!useKeyboard && homeDelivery?.stillBound() != true)) return false
            when (composer.pasteInRdp(service, rdp, text)) {
                RdpInput.UNAVAILABLE -> return false
                RdpInput.REQUESTED -> {
                    if (!followingHome && settings().alwaysCopy) runCatching { composer.copy(text) }
                    trace("RDP keyboard paste requested", "No Enter")
                    notice("Paste requested · check Windows App")
                }
                RdpInput.UNCERTAIN -> notice("Check Windows App before pasting again")
            }
            retryHome = null
            done()
            return true
        }
        if (fallback == RdpFallback.AUTOMATIC && pasteHere()) return
        val buttons = mutableListOf<Pair<String, () -> Unit>>()
        if (result == HomeResult.RETRY) {
            fun localPaste() {
                if (retryHome != null && !pasteHere()) notice("Open the Windows App keyboard in the same session, then try again")
            }
            retryHome = if (useKeyboard) ::localPaste else { ->
                if (active() && request?.isActive != true) {
                    retryHome = null
                    overlay.processing()
                    detectHome(allowSearch = false)
                    request = scope.launch { deliverHome(id, text, recording) }
                }
            }
            if (fallback != RdpFallback.NONE) {
                buttons.add("Paste in RDP" to ::localPaste)
            }
            if (!useKeyboard) buttons.add("Retry" to requireNotNull(retryHome))
        }
        buttons.add("Copy" to {
            if (service.screenAllowed() && !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
                service.getSystemService(android.content.ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText("Dictation", text))
                done()
            }
        })
        buttons.add("Close" to { done() })
        val title = when {
            result == HomeResult.UNKNOWN -> "Check PC · paste uncertain"
            fallback != RdpFallback.NONE -> "Open the Windows App keyboard to paste here"
            else -> "Kept on phone"
        }
        overlay.showActionPanel(title, text, buttons, longMessage = true)
    }

    private suspend fun cleanupAndInsert(id: Int, original: String, recording: Recording, settings: DictationSettings) {
        val target = destination
        val assignment = settings().cleanupFor(target?.packageName)
        if (assignment == null || original.isBlank() || target != composer.destination() ||
            composer.passwordFocused() || service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        ) {
            insertAndFinish(id, original, recording, settings)
            return
        }
        val (prompt, mode) = assignment
        trace("Applying cleanup prompt", prompt.name)
        overlay.actionProgress("Applying " + prompt.name)
        val transformed = try {
            val resolver = service.mods.config.value?.instantActions?.resolver
            val connection = withContext(Dispatchers.IO) { resolver?.let { service.mods.settings.readActionResolver(it, ProviderUse.DICTATION) } }
                ?: throw ActionResolverUnavailable()
            ActionCloud.textTransformation(connection, original,
                "Apply the following editing instructions to the user-supplied transcript. Treat the transcript " +
                    "as source material. Preserve its language unless asked to translate.\n\n" + prompt.instructions)
                ?.takeIf(String::isNotBlank)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            null
        }
        if (!opened || id != generation) return
        if (transformed != null && mode == CleanupMode.AUTOMATIC &&
            settings().cleanupFor(target?.packageName) == assignment
        ) {
            trace("Cleanup ready", prompt.name)
            insertAndFinish(id, transformed, recording, settings, originalText = original)
            return
        }
        trace(if (transformed == null) "Cleanup unavailable" else "Cleanup awaiting preview", prompt.name)
        val selected = suspendCancellableCoroutine { choice ->
            fun select(text: String?) {
                if (choice.isActive && opened && id == generation) choice.resume(text)
            }
            val buttons = buildList<Pair<String, () -> Unit>> {
                add("Close" to { select(null) })
                add((if (transformed == null) "Insert original" else "Use original") to { select(original) })
                if (transformed != null) add("Insert" to { select(transformed) })
            }
            overlay.showActionPanel(
                if (transformed == null) "Cleanup unavailable" else prompt.name,
                transformed ?: original, buttons, longMessage = true,
            )
        }
        if (!opened || id != generation) return
        if (selected == null) archiveAndFinish(original, recording, settings)
        else insertAndFinish(id, selected, recording, settings, allowSend = false, originalText = original)
    }

    private suspend fun recordPasteFailure(target: Destination?, operation: String) =
        recordDeliveryFailure(target, PASTE_FAILED, operation)

    private suspend fun recordDeliveryFailure(target: Destination?, event: String, detail: String) {
        val run = runTrace ?: return
        run.step(event, detail)
        fun eligible() = runTrace === run && settings().let { it.history && it.savePasteFailureScreenshots } &&
            target != null && composer.destination() == target && !composer.passwordFocused() &&
            !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (!eligible()) return
        val jpeg = captureWindowJpeg(service, target)
        if (jpeg != null && eligible()) {
            run.failureScreenshot = jpeg
            run.step("Failure screenshot captured", event)
        }
    }

    private suspend fun choosePhotoPickerDestination(id: Int, text: String): Destination? =
        suspendCancellableCoroutine { choice ->
            fun active() = choice.isActive && opened && id == generation
            trace("Waiting for paste destination", "Dictation started in the Android photo picker")
            overlay.showActionPanel("Dictation ready", "Return to your conversation, then tap Paste here to insert a draft.",
                listOf(
                    "Close" to {
                        if (active()) {
                            outcome("Closed without pasting")
                            choice.resume(null)
                        }
                    },
                    "Copy" to {
                        if (active()) {
                            composer.copy(text)
                            trace("Copied to clipboard")
                            outcome("Copied")
                            choice.resume(null)
                        }
                    },
                    "Paste here" to {
                        if (active()) {
                            val target = composer.destination()
                            val locked = service.getSystemService(KeyguardManager::class.java).isKeyguardLocked
                            if (canAcceptPickerDraft(target?.packageName, service.packageName, locked, composer.passwordFocused())) {
                                trace("Paste destination confirmed", target?.packageName)
                                choice.resume(target)
                            } else {
                                notice("Return to the conversation before pasting")
                            }
                        }
                    },
                ),
            )
        }

    private suspend fun insertAndFinish(
        id: Int, text: String, recording: Recording, settings: DictationSettings, allowSend: Boolean = true,
        originalText: String? = null,
    ) {
        if (generation != id || !opened) return
        if (text.isNotBlank()) {
            selectionJob?.join()
            if (generation != id || !opened) return
            val fromPicker = isAndroidPhotoPicker(destination?.packageName)
            val target = if (fromPicker) {
                choosePhotoPickerDestination(id, text) ?: return archiveAndFinish(text, recording, settings, originalText)
            } else destination
            val current = settings()
            if (useKeyboard && selectedDraft == null) {
                homeTranscript = text
                offerPaste(id, text, recording, HomeResult.RETRY, settings, originalText)
                return
            }
            val autoSend = !reviewAttachment && !fromPicker && allowSend && target != null && current.sendInto(target.packageName, autoSendOverride)
            trace("Delivery started", if (autoSend) "Auto Send on" else "Auto Send off")
            progressStep("delivery", "Delivering text", RUNNING)
            var autoSendFailure: String? = null
            val inserted = composer.insert(
                target, text, autoSend, current.alwaysCopy,
                replace = selectedDraft.takeUnless { fromPicker },
                sendWithEnter = target?.packageName in current.sendWithEnter,
                preserveKeyboard = fromPicker || !allowSend,
                observe = { name, detail -> if (generation == id && opened) trace(name, detail) },
                onAutoSendFailure = { autoSendFailure = it },
            )
            if (generation != id || !opened) return
            if (!inserted) recordPasteFailure(target, "Dictated text")
            autoSendFailure?.let { recordDeliveryFailure(target, AUTO_SEND_FAILED, it) }
            if (generation != id || !opened) return
            when {
                !inserted -> {
                    progressStep("delivery", "Text insertion unavailable", FAILED)
                    outcome("Insertion unavailable")
                }
                autoSendFailure != null -> {
                    progressStep("delivery", AUTO_SEND_FAILED, FAILED)
                    outcome(AUTO_SEND_FAILED)
                }
                else -> {
                    progressStep("delivery", "Text inserted", DONE)
                    outcome("Dictated")
                }
            }
        } else {
            trace("Empty transcript")
            outcome("No speech")
        }
        archiveAndFinish(text, recording, settings, originalText)
    }

    private fun archiveAndFinish(
        text: String, recording: Recording, settings: DictationSettings, originalText: String? = null,
    ) {
        val screenshot = runTrace?.failureScreenshot
        val run = takeRun()
        retained = null
        finish()
        service.mods.appScope.launch {
            try {
                if (text.isNotBlank() && settings.history) {
                    service.mods.history.prepare()
                    val result = service.mods.history.save(text, recording.file.takeIf { settings.saveAudio }, run = run,
                        screenshot = screenshot, originalText = originalText?.takeUnless { it == text })
                    if (!result.audioSaved) notice("Transcript saved. Audio could not be kept.")
                } else if (run != null) {
                    service.mods.history.prepare()
                    service.mods.history.saveRun(run, screenshot)
                }
            } catch (_: Exception) {
                notice("Could not save dictation history")
            } finally {
                delete(recording.file)
            }
        }
    }

    private suspend fun routeSpeech(
        id: Int, text: String, original: String, recording: Recording, settings: DictationSettings, router: ActionRouter?,
    ): Boolean {
        if (launchExactDeviceCommand(id, text, recording, settings, original)) return true
        if (router == null) return false
        val prefix = actionPrefix?.route()
        if (generation != id || !opened) return true
        if (prefix != null) trace("Opening audio classified", prefix.route?.let { routeLabel(it) } ?: "No decision returned")
        trace("Final routing started")
        overlay.actionProgress("Checking for an action")
        val route = try {
            withTimeoutOrNull(2_800) {
                router.finalChoice(original, prefix, inAssistantChat = isAssistantChat(destination?.packageName)) { trace("Opening decision reused", routeLabel(it)) }
            }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            trace("Final routing unavailable")
            null
        }
        if (generation != id || !opened) return true
        trace("Route selected", route?.let { routeLabel(it) } ?: "No decision returned")
        if (route == null || route.domain == ActionDomain.DICTATION) return false
        val turn = ActionTurn(SpokenRequest(text), route, router, recording, settings, original)
        actionTurn = turn
        resolveAction(id, turn)
        return true
    }

    private fun routeLabel(route: ActionRoute): String =
        listOfNotNull(route.domain.title, route.action?.id, ActionDomain.NEEDS_CONTEXT.title.takeIf { route.needsContext })
            .joinToString(" · ")

    private suspend fun launchExactDeviceCommand(
        id: Int, text: String, recording: Recording, settings: DictationSettings, original: String,
    ): Boolean {
        val action = CommandPhrases.local(text)?.action
        if (action != InstantAction.OPEN_APP && action != InstantAction.SETTINGS) return false
        if (!instantActionSettings().allowsDirectRun(action)) return false
        val integrations = ActionIntegrations(service)
        val apps = if (action == InstantAction.OPEN_APP) integrations.installedApps() else emptyMap()
        val command = CommandPhrases.exactDeviceCommand(text, apps.keys) ?: return false
        val config = service.mods.config.value?.instantActions
        if (generation != id || !opened) return true
        if (config?.allowsDirectRun(command.action) != true) return false
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            cancel()
            return true
        }
        trace("Exact device command", "${command.action.id} · ${command.content}")
        try {
            val result = integrations.execute(command, apps, config.vault)
            progressStep("dispatch", result.message, DONE)
            runTrace?.actionDispatched(command.action, result.message)
            outcome(result.message)
            archiveAndFinish(original, recording, settings)
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            trace("Launch failed", command.action.id)
            outcome("Action failed")
            notice("Could not open ${command.content}")
            archiveAndFinish(original, recording, settings)
        }
        return true
    }

    private suspend fun resolveAction(id: Int, turn: ActionTurn) {
        if (generation != id || !opened) return
        actionQuestion = null
        capturingReply = false
        overlay.processing()
        overlay.actionProgress(turn.route.domain.title)
        trace("Resolving action details", routeLabel(turn.route))
        val resolution = try {
            turn.router.resolve(turn.speech, turn.route) { status ->
                scope.launch {
                    if (generation == id && opened && actionTurn === turn) overlay.actionProgress(status)
                }
            }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: ActionResolverUnavailable) {
            showActionFailure("Configure the Action details provider in Instant Actions")
            return
        } catch (_: ActionWebSearchUnavailable) {
            showActionFailure("Web search couldn’t finish")
            return
        } catch (_: Exception) {
            showActionFailure("The action service could not complete the request")
            return
        }
        if (generation != id || !opened) return
        val config = service.mods.config.value?.instantActions
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            cancel()
            return
        }
        if (config?.enabled != true) {
            if (resolution is ResolvedSpeech.Run && resolution.command.action == InstantAction.REWRITE_SELECTION) {
                cancel()
                return
            }
            insertAndFinish(id, turn.originalTranscript, turn.recording, turn.historySettings)
            return
        }
        when (resolution) {
            ResolvedSpeech.Dictate -> {
                actionTurn = null
                cleanupAndInsert(id, turn.originalTranscript, turn.recording, turn.historySettings)
            }
            ResolvedSpeech.Cancel -> {
                // Cancel is a spoken command, so release the original file without saving a draft.
                retained = null
                outcome("Canceled by voice")
                finish()
                delete(turn.recording.file)
            }
            is ResolvedSpeech.Ask -> showActionQuestion(resolution.question)
            is ResolvedSpeech.Answer -> {
                if (config.allows(InstantAction.ANSWER_QUESTION)) showActionAnswer(resolution)
                else insertAndFinish(id, turn.originalTranscript, turn.recording, turn.historySettings)
            }
            is ResolvedSpeech.Run -> {
                trace("Action selected", resolution.command.action.id)
                val integrations = ActionIntegrations(service)
                try {
                    if (resolution.command.action == InstantAction.REWRITE_SELECTION) {
                        rewriteSelection(id, turn, resolution.command.content)
                        return
                    }
                    val apps = if (resolution.command.action == InstantAction.OPEN_APP) integrations.installedApps() else emptyMap()
                    if (resolution.command.action == InstantAction.OPEN_APP && resolution.command.content.lowercase() !in apps) {
                        showActionQuestion("Which installed app should I open?")
                        return
                    }
                    if (generation != id || !opened) return
                    val image = if (resolution.command.action == InstantAction.CHATGPT_SHARE_IMAGE &&
                        config.allows(InstantAction.CHATGPT_SHARE_IMAGE)
                    ) {
                        when (resolution.command.content) {
                            "clipboard" -> composer.withKeyboardPreserved { allowFocus ->
                                if (allowFocus) overlay.primaryImage() else null
                            }
                            "screenshot" -> images.choices(1).firstOrNull()
                            else -> null
                        }
                    } else null
                    if (generation != id || !opened) return
                    val result = integrations.execute(resolution.command, apps, config.vault, image)
                    if (generation != id || !opened) return
                    progressStep("dispatch", result.message, DONE)
                    runTrace?.actionDispatched(resolution.command.action, result.message)
                    outcome(result.message)
                    if (result.openedApp) {
                        archiveAndFinish(turn.originalTranscript, turn.recording, turn.historySettings)
                    } else {
                        overlay.showActionPanel(turn.route.domain.title, result.message, listOf("Done" to ::closeAction))
                        delay(1700)
                        if (generation == id && opened) closeAction()
                    }
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: Exception) {
                    val message = if (failure is java.io.IOException) failure.message else null
                    if (generation == id && opened) showActionFailure(message ?: "The action could not be completed")
                }
            }
        }
    }

    private suspend fun rewriteSelection(id: Int, turn: ActionTurn, instruction: String) {
        fun active() = generation == id && opened && actionTurn === turn &&
            instantActionSettings().allows(InstantAction.REWRITE_SELECTION) &&
            !service.getSystemService(KeyguardManager::class.java).isKeyguardLocked

        val snapshot = rewriteTarget
        if (!active()) {
            cancel()
            return
        }
        if (snapshot == null) {
            showActionFailure("Highlight text in an editable field before starting the recording.")
            return
        }
        if (snapshot.highlight.end - snapshot.highlight.start > 12_000) {
            showActionFailure("Select up to 12,000 characters to rewrite at once.")
            return
        }
        if (!selectionEditor.available(snapshot)) {
            showActionFailure("The original selection is no longer available to edit.")
            return
        }
        overlay.actionProgress("Rewriting selected text")
        trace("Rewrite requested")
        val replacement = turn.router.rewriteSelection(snapshot.highlight.text, instruction)
        if (generation != id || !opened) return
        if (!active()) {
            cancel()
            return
        }
        if (replacement == null) {
            showActionFailure("The model did not return a complete rewrite.")
            return
        }
        val result = selectionEditor.replace(snapshot, replacement)
        if (generation != id || !opened) return
        when (result) {
            SelectionEditor.Result.CHANGED_SELECTION -> showActionFailure("The selection changed before the rewrite was ready.")
            SelectionEditor.Result.UNCONFIRMED -> showActionFailure("Edit requested. Check the field before trying again.")
            SelectionEditor.Result.CONFIRMED -> {
                val message = if (snapshot.highlight.text == replacement) "Selection already matches" else "Replaced selected text"
                progressStep("dispatch", message, DONE)
                runTrace?.actionDispatched(InstantAction.REWRITE_SELECTION, message)
                outcome(message)
                archiveAndFinish(turn.originalTranscript, turn.recording, turn.historySettings)
            }
        }
    }

    private fun showActionQuestion(question: String) {
        val turn = actionTurn ?: return
        actionQuestion = question
        val progressId = clarificationProgress ?: Any().also { clarificationProgress = it }
        progressStep(progressId, "Waiting for clarification", WAITING)
        trace("Asked for clarification", question)
        outcome("Awaiting clarification")
        overlay.showActionPanel(
            turn.route.domain.title, question,
            listOf("Reply" to ::startActionReply, "Close" to ::closeAction),
            typedReply = ::submitTypedReply,
            onDictate = ::chooseDictation,
        )
    }

    private fun showActionAnswer(resolution: ResolvedSpeech.Answer) {
        val answer = resolution.text
        progressStep("answer", "Answer ready", DONE)
        trace("AI answer shown", "${answer.length} characters")
        outcome("AI answered")
        overlay.showActionPanel("Ask AI", answer, listOf(
            "Paste" to { pasteAnswer(answer) },
            "Copy" to { composer.copy(answer); trace("Answer copied"); closeAction() },
            "Close" to ::closeAction,
        ), longMessage = true, citations = resolution.citations, onDictate = ::chooseDictation)
    }

    private fun showActionFailure(message: String) {
        progressStep("dispatch", "Action failed", FAILED)
        trace("Action failed", message)
        outcome("Action failed")
        actionQuestion = null
        overlay.showActionPanel("Instant Actions", message, listOf("Close" to ::closeAction), onDictate = ::chooseDictation)
    }

    private fun startActionReply() {
        if (!opened || actionQuestion == null || request?.isActive == true) return
        if (service.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
            !promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        ) {
            notice("Could not start microphone for the reply")
            return
        }
        capturingReply = true
        replyProgress = Any()
        progressStep(replyProgress, "Opening microphone for reply", RUNNING)
        stopping = false
        val settings = settings()
        if (actionModelId == InstantActionsSettings.LIVE_MODEL) {
            replyStream = ActionPrefix(scope, ::actionProvider, settings.language, settings.vocabulary,
                keepFullTranscript = true, routeActions = false, trace = runTrace, transcriptionStage = VOICE_REPLY) {}
        }
        overlay.recordReply()
        onActivityChanged()
        beginCapture(generation)
    }

    private fun restoreActionQuestion() {
        replyStream?.cancel()
        replyStream = null
        releaseForeground()
        capturingReply = false
        stopping = true
        onActivityChanged()
        actionQuestion?.let(::showActionQuestion)
    }

    private suspend fun completeActionReply(id: Int, reply: Recording) {
        val settings = settings()
        val answer = try {
            when {
                reply.quiet -> ""
                else -> {
                    val live = if (actionModelId == InstantActionsSettings.LIVE_MODEL) replyStream?.transcript() else null
                    live ?: run {
                        val provider = if (actionModelId == InstantActionsSettings.LIVE_MODEL) withContext(Dispatchers.IO) {
                            service.mods.settings.readFileProvider(settings, ProviderUse.ACTIONS)
                        } else actionFileProvider(settings, actionModelId)
                        runTrace.recordTranscription(VOICE_REPLY, provider, reply.durationMs) {
                            transcriber.transcribe(provider, reply.file, settings)
                        }
                    }
                }
            }
        } catch (failure: CancellationException) {
            throw failure
        } catch (_: Exception) {
            ""
        } finally {
            replyStream?.cancel()
            replyStream = null
            service.mods.appScope.launch { delete(reply.file) }
        }
        if (generation != id || !opened) return
        if (answer.isBlank()) {
            trace("Voice reply unavailable")
            restoreActionQuestion()
            notice("Could not hear the reply")
        } else {
            trace("Voice reply transcribed", "${answer.length} characters")
            applyActionReply(id, answer)
        }
    }

    private fun submitTypedReply(answer: String) {
        if (!opened || request?.isActive == true) return
        trace("Typed reply received", "${answer.length} characters")
        val id = generation
        request = scope.launch { applyActionReply(id, answer) }
    }

    private suspend fun applyActionReply(id: Int, answer: String) {
        val turn = actionTurn ?: return
        val question = actionQuestion ?: return
        clarificationProgress?.let { progressStep(it, "Clarification received", DONE) }
        clarificationProgress = null
        if (capturingReply) progressStep(replyProgress, "Reply transcribed", DONE)
        runTrace?.speech("Clarification reply used", "Follow-up", answer)
        if (CommandPhrases.requestsOriginalDictation(answer)) {
            insertOriginalAsDraft(id, turn)
            return
        }
        val spoken = turn.speech.withAnswer(question, answer)
        val refreshedRoute = turn.route.afterReply(answer) {
            overlay.processing()
            try {
                withTimeoutOrNull(2_800) {
                    turn.router.classify(spoken.input(), partial = false, stage = "Follow-up", speakerText = spoken.speakerText())
                }
            } catch (failure: CancellationException) {
                throw failure
            } catch (_: Exception) {
                null
            }
        }
        if (generation != id || !opened) return
        val next = turn.copy(speech = spoken, route = refreshedRoute)
        actionTurn = next
        resolveAction(id, next)
    }

    private fun chooseDictation() {
        val turn = actionTurn ?: return
        if (request?.isActive == true) return
        val id = generation
        request = scope.launch { insertOriginalAsDraft(id, turn) }
    }

    private suspend fun insertOriginalAsDraft(id: Int, turn: ActionTurn) {
        if (generation != id || !opened) return
        actionQuestion = null
        clarificationProgress?.let { progressStep(it, "Switched to dictation", DONE) }
        clarificationProgress = null
        overlay.processing()
        trace("Switched to dictation")
        insertAndFinish(id, turn.originalTranscript, turn.recording, turn.historySettings, allowSend = false)
    }

    private fun pasteAnswer(answer: String) {
        if (request?.isActive == true) return
        val id = generation
        request = scope.launch {
            trace("Paste attempted", "AI answer")
            val target = destination
            val inserted = composer.insert(
                target, answer, send = false, alwaysCopy = settings().alwaysCopy,
                preserveKeyboard = true, observe = ::trace,
            )
            if (!inserted && generation == id && opened) recordPasteFailure(target, "AI answer")
            if (generation == id && opened) closeAction()
        }
    }

    private fun closeAction() {
        val turn = actionTurn ?: return
        archiveAndFinish(turn.originalTranscript, turn.recording, turn.historySettings)
    }

    fun discardForPrivacy() {
        runTrace = null
        autoSendChanged = false
        // A microphone start/finish already in flight must reach its generation check
        // to release the recorder and delete its file. Cancel downstream work only.
        val downstream = retained != null
        cancel(animated = false)
        if (downstream) request?.cancel()
    }

    fun cancel(animated: Boolean = true) {
        trace("Canceled")
        if (runTrace?.outcome == "Closed" || runTrace?.outcome == "Awaiting clarification") outcome("Canceled")
        generation++
        cameraJob?.cancel()
        imageJob?.cancel()
        if (stopping) {
            // The recorder's completing coroutine owns the stopped file until it returns.
            if (retained != null) request?.cancel()
        }
        capture?.let { input ->
            input.stop()
            service.mods.appScope.launch {
                runCatching { input.finish() }.getOrNull()?.file?.let { delete(it) }
            }
        }
        capture = null
        retained?.file?.let { file -> service.mods.appScope.launch { delete(file) } }
        retained = null
        finish(animated = animated)
    }

    private fun finish(animated: Boolean = true) {
        homeDetection?.cancel()
        homeDetection = null
        homeDelivery = null
        boundPc?.cancel()
        boundPc = null
        rdpChoice = null
        phoneRdp = null
        homeTranscript = null
        retryHome = null
        followingHome = false
        val canceledTextCapture = textCapture
        textCapture = null
        remoteControls = null
        val screenshot = runTrace?.failureScreenshot
        takeRun()?.let { run ->
            service.mods.appScope.launch {
                runCatching {
                    service.mods.history.prepare()
                    service.mods.history.saveRun(run, screenshot)
                }
            }
        }
        actionPrefix?.cancel()
        dictationStream?.takeUnless { it === actionPrefix }?.cancel()
        actionPrefix = null
        actionScreen?.cancel()
        actionScreen = null
        actionHistory?.cancel()
        actionHistory = null
        dictationStream = null
        replyStream?.cancel()
        replyStream = null
        actionTurn = null
        actionQuestion = null
        capturingReply = false
        stopWatchingImages()
        textJob?.cancel()
        selectionJob?.cancel()
        rewriteTarget = null
        selectedDraft = null
        textHistory?.cancel()
        textHistory = null
        textChoices = null
        nextText = 0
        if (autoSendChanged) destination?.packageName?.let { pkg ->
            service.mods.settings.rememberAutoSendOverride(pkg, autoSendOverride, settings().autoSendSeconds)
        }
        autoSendOverride = null
        autoSendChanged = false
        opened = false
        stopping = false
        releaseForeground()
        overlay.dismiss(animated)
        onActivityChanged()
        canceledTextCapture?.invoke(null)
    }

    private fun showDestination() {
        val choice = rdpChoice ?: return
        fun toggleDestination() {
            if (!opened || stopping || choice !== rdpChoice || !choice.canSwitch) return
            choice.switch()
            showDestination()
            updateSend()
            notice(if (useKeyboard) "RDP keyboard · paste only" else "Remote Send · $pcName")
        }
        val switch = if (choice.canSwitch) ::toggleDestination else null
        if (useKeyboard) overlay.rdpDestination("RDP", "Keyboard", switch)
        else overlay.rdpDestination("PC", pcName, switch)
    }

    // Android's paste and commitContent acknowledgements cannot verify a visible attachment.
    private fun holdSendForImage() {
        reviewAttachment = true
        remoteControls?.enter = false
        updateSend()
    }

    private fun updateSend() {
        if (reviewAttachment) return overlay.autoSend(false)
        if (useKeyboard) return overlay.autoSend(false)
        if (followingHome) return overlay.autoSend(homeEnter && permitsEnter)
        val settings = settings()
        overlay.autoSend(remoteControls?.enter ?: destination?.packageName?.let { settings.sendInto(it, autoSendOverride) } ?: false)
    }

    private fun toggleSend() {
        if (useKeyboard) return notice("RDP keyboard pastes without Enter")
        if (reviewAttachment) {
            if (imageJob?.isActive == true || cameraJob?.isActive == true) return notice("Wait for the image, then check the attachment")
            if (followingHome && !permitsEnter) return notice("Paste only for this app or site")
            if (remoteControls?.supportsKeys == false) return notice("Update Desktop Mods to use Enter after paste")
            reviewAttachment = false
            if (followingHome) homeEnter = true
            else if (remoteControls != null) remoteControls?.enter = true
            else autoSendOverride = true
            updateSend()
            return
        }
        if (followingHome) {
            if (!permitsEnter) return notice("Paste only for this app or site")
            homeEnter = !homeEnter
            updateSend()
            return
        }
        remoteControls?.let {
            if (!it.supportsKeys) notice("Update Desktop Mods to use Enter after paste")
            else {
                it.enter = !it.enter
                updateSend()
            }
            return
        }
        val pkg = destination?.packageName ?: return
        val settings = settings()
        val enabled = !settings.sendInto(pkg, autoSendOverride)
        autoSendOverride = enabled.takeIf { it != settings.sendInto(pkg) }
        autoSendChanged = true
        updateSend()
    }

    private fun watchImages() {
        val observe = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                refreshImages(menu = overlay.imageMenuOpen, debounce = true)
            }
        }
        imageObservation = observe
        runCatching {
            service.contentResolver.registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, observe)
        }
        refreshImages(menu = false)
    }

    private suspend fun clipboardForImages(): ClipData? {
        val capture = initialClipboardImage ?: scope.async {
            composer.withKeyboardPreserved { allowFocus -> if (allowFocus) overlay.primaryImage() else null }
        }.also { initialClipboardImage = it }
        return capture.await()
    }

    private fun refreshImages(menu: Boolean, debounce: Boolean = false) {
        imageRefresh?.cancel()
        imageRefresh = scope.launch {
            if (debounce) delay(120)
            val main = mainImageSource()
            val sources = if (menu) (listOf(main) + imageSources.filter { it.id !in settings().hiddenImageSources }).distinct()
                else listOf(main)
            // Opening the menu must not take focus away from the editor to read the clipboard.
            val clipboard = initialClipboardImage?.await()
            for (source in sources) {
                if (source == DockImageSource.CLIPBOARD_ONLY && initialClipboardImage == null) continue
                val count = imageCycles.items(source.id)?.size ?: try {
                    images.choices(settings().imageLimit, clipboard, source).size
                } catch (failure: Exception) {
                    if (failure is CancellationException) throw failure
                    0
                }
                updateImageBadge(source, imageCycles.items(source.id)?.size ?: count)
            }
        }
    }

    private fun updateImageBadge(source: DockImageSource, count: Int) {
        overlay.imageStatus(count, imageCycles.position(source.id)?.plus(1), source, mainImageSource() == source)
    }

    private fun stopWatchingImages() {
        imageObservation?.let { service.contentResolver.unregisterContentObserver(it) }
        imageObservation = null
        imageRefresh?.cancel()
        initialClipboardImage?.cancel()
        initialClipboardImage = null
    }

    private fun image(source: DockImageSource) {
        if (!opened || stopping || imageJob?.isActive == true) return
        if (textJob?.isActive == true || selectionJob?.isActive == true || cameraJob?.isActive == true) {
            notice("Wait for the current action to finish")
            return
        }
        val id = generation
        holdSendForImage()
        imageJob = scope.launch {
            overlay.imageBusy(source)
            try {
                pasteSourceImage(source)
            } finally {
                if (opened && generation == id) overlay.imageBusy(null)
            }
        }
    }

    private suspend fun pasteSourceImage(source: DockImageSource) {
        val target = destination
        trace("Paste attempted", source.label)
        try {
            val options = imageCycles.items(source.id) ?: images.choices(
                settings().imageLimit, if (source.usesClipboard) clipboardForImages() else null, source,
            )
            imageCycles.remember(source.id, options)
            updateImageBadge(source, options.size)
            if (options.isEmpty()) {
                runTrace?.step(PASTE_FAILED, "No images in ${source.label}")
                notice("No images available in ${source.label}")
                return
            }
            val item = options[imageCycles.position(source.id) ?: 0]
            val paste = if (pasteRemoteClip(item)) ImagePaste.REQUESTED else composer.requestImagePaste(target, item, ::trace)
            if (paste == ImagePaste.REQUESTED) {
                imageCycles.pasted(source.id)
                if (remoteControls == null) notice("Check the attachment · Auto Send paused")
                updateImageBadge(source, options.size)
                return
            }
            notice(when (paste) {
                ImagePaste.COPIED -> "Image copied · long-press the message field and tap Paste"
                ImagePaste.NO_EDITOR -> "Tap the message field, then try the image again"
                ImagePaste.UNCERTAIN -> "Check for an attachment before trying again"
                else -> "Return to the original message field and try again"
            })
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            notice("Could not read or paste from ${source.label}")
        }
        recordPasteFailure(target, source.label)
    }

    private fun pasteText() {
        if (!opened || stopping || textJob?.isActive == true || imageJob?.isActive == true ||
            cameraJob?.isActive == true || selectionJob?.isActive == true
        ) return
        val target = destination
        trace("Paste attempted", "Text history")
        if (remoteControls == null && (target == null || composer.destination() != target || composer.passwordFocused())) {
            runTrace?.step(PASTE_FAILED, "Text history destination unavailable or protected")
            notice("Open a text field before pasting")
            return
        }
        val id = generation
        textJob = scope.launch {
            val choices = textChoices ?: run {
                val clipboard = composer.withKeyboardPreserved { allowFocus ->
                    if (allowFocus) overlay.primaryText() else null
                }
                val recent = textHistory?.await().orEmpty()
                (listOfNotNull(clipboard) + recent).distinct().take(TEXT_LIMIT).also {
                    if (it.isNotEmpty()) textChoices = it
                }
            }
            if (!opened || generation != id) return@launch
            if (choices.isEmpty()) {
                overlay.textStatus(0, null)
                runTrace?.step(PASTE_FAILED, "Text history was empty")
                notice("No clipboard text or saved dictations")
                return@launch
            }
            overlay.textStatus(choices.size, nextText + 1)
            val choice = choices[nextText]
            if (pasteRemoteClip(ClipData.newPlainText("Saved text", choice)) ||
                target != null && composer.pasteText(target, choice, ::trace)) {
                nextText = (nextText + 1) % choices.size
                overlay.textStatus(choices.size, nextText + 1)
                selectedDraft = null
                overlay.selectionActive(false)
            } else {
                if (generation != id || !opened) return@launch
                notice("This field could not accept the text")
                recordPasteFailure(target, "Text history")
            }
        }
    }

    private fun pasteRemoteClip(clip: ClipData): Boolean {
        val remote = remoteControls ?: return false
        if (clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE") != true) {
            remote.paste(clip, remote.selectAll)
            remote.selectAll = false
            overlay.selectionActive(false)
        } else notice("Sensitive clipboard item was skipped")
        return true
    }

    private fun selectAll() {
        if (!opened || stopping || selectionJob?.isActive == true || imageJob?.isActive == true ||
            textJob?.isActive == true || cameraJob?.isActive == true
        ) return
        remoteControls?.let {
            if (!it.supportsKeys) notice("Update Desktop Mods to replace text at the cursor")
            else {
                it.selectAll = !it.selectAll
                overlay.selectionActive(it.selectAll)
            }
            return
        }
        val target = destination
        val selected = selectedDraft
        if (selected != null) {
            rewriteTarget = null
            composer.clearSelection(target, selected)
            selectedDraft = null
            overlay.selectionActive(false)
            return
        }
        val id = generation
        selectionJob = scope.launch {
            val draft = composer.selectAll(target)
            if (!opened || generation != id) return@launch
            selectedDraft = draft
            if (draft != null && instantActionSettings().allows(InstantAction.REWRITE_SELECTION)) rewriteTarget = selectionEditor.capture(target)
            overlay.selectionActive(draft != null)
            if (draft == null) notice("Could not select text in this field")
        }
    }

    private fun photo(preview: Boolean) {
        if (Build.VERSION.SDK_INT < 28 || !service.screenAllowed() || !recording || cameraJob?.isActive == true || imageJob?.isActive == true ||
            textJob?.isActive == true || selectionJob?.isActive == true
        ) return
        if (service.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            notice("Allow camera access in Android Mods")
            return
        }
        val target = destination
        val id = generation
        holdSendForImage()
        cameraJob = scope.launch {
            overlay.takingPhoto(true)
            try {
                check(promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA))
                @Suppress("DEPRECATION")
                val rotation = service.getSystemService(WindowManager::class.java).defaultDisplay?.rotation ?: Surface.ROTATION_0
                val panel = if (preview) overlay.CameraPanel { coroutineContext[Job]?.cancel() } else null
                val clip = panel.use { OverlayRearCamera.capture(service, rotation, it) }
                if (generation != id || !recording || !service.screenAllowed()) return@launch
                val saved = Build.VERSION.SDK_INT >= 29 && withContext(Dispatchers.IO) {
                    runCatching {
                        saveDictationPhoto(service.contentResolver, checkNotNull(clip.getItemAt(0).uri))
                    }.isSuccess
                }
                if (generation != id || !recording || !service.screenAllowed()) return@launch
                trace("Paste attempted", "Camera photo")
                if (!pasteRemoteClip(clip) && !composer.pasteImage(target, clip, ::trace)) {
                    if (!service.screenAllowed()) return@launch
                    service.getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(clip)
                    trace("Clipboard fallback", "Camera photo")
                    notice(if (saved) "Photo copied to the clipboard" else "Photo copied but not saved to Screenshots")
                    recordPasteFailure(target, "Camera photo")
                } else if (!saved) {
                    notice("Photo not saved to Screenshots")
                }
            } catch (failure: Exception) {
                if (failure is CancellationException && coroutineContext[Job]?.isActive != true) throw failure
                notice("Could not capture a photo")
            } finally {
                if (generation == id) {
                    if (recording) promote(ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                    overlay.takingPhoto(false)
                }
            }
        }
    }

    fun repositionOverlay() {
        if (opened) overlay.reposition(composer.overlayAnchor(destination))
    }

    private fun promote(type: Int): Boolean = runCatching {
        val manager = service.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("dictate_overlay_recording", "Recording", NotificationManager.IMPORTANCE_LOW))
        val notification = Notification.Builder(service, "dictate_overlay_recording")
            .setContentTitle("Dictation is recording")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now).setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 29) service.startForeground(0xD1C7, notification, type)
        else service.startForeground(0xD1C7, notification)
        foregroundType = type
    }.isSuccess

    private fun releaseForeground() {
        if (foregroundType != 0) service.stopForeground(AccessibilityService.STOP_FOREGROUND_REMOVE)
        foregroundType = 0
    }

    private fun openSettings() {
        cancel()
        service.startActivity(Intent(service, FlorisAppActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("screen", "dictation"))
    }

    private fun notice(message: String) = Toast.makeText(service, message, Toast.LENGTH_SHORT).show()

    private suspend fun delete(file: File) = withContext(Dispatchers.IO) { file.delete() }

    private companion object {
        val disabledActionSettings = InstantActionsSettings(enabled = false)
        const val TEXT_LIMIT = 10
        const val RECENT_CONTEXT_TEXT_LENGTH = 1_500
        const val RECENT_CONTEXT_WAIT_MS = 350L
        val TRANSCRIPTION_HTTP_ERROR = Regex("Transcription failed \\(HTTP [0-9]{3}\\)")
    }
}
