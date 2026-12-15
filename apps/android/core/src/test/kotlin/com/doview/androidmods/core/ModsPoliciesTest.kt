package com.doview.androidmods.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ModsPoliciesTest {
    @Test fun volumePanelBlocksNewShortcutsButKeepsTheActiveFinishGesture() {
        val settings = DictationSettings(volumeEnabled = true, singleTap = true,
            volumeRules = mapOf("hold" to VolumeAction.HOLD, "excluded" to VolumeAction.LOWER_VOLUME))
        fun press(pkg: String, panel: Boolean) = VolumeDownGesture.Target(pkg,
            settings.volumeAction(pkg, panelVisible = panel, recording = true), true, 42)
        for (pkg in listOf("tap", "hold")) {
            assertEquals(VolumeAction.LOWER_VOLUME, settings.volumeAction(pkg, panelVisible = true))
            val gesture = VolumeDownGesture()
            val target = press(pkg, false)
            assertEquals(VolumeDownGesture.Down.STARTED, gesture.keyDown(0, 10L, false, target))
            assertEquals(press(pkg, true), gesture.targetFor(0, 10L))
            assertEquals(VolumeDownGesture.Up.TAP, gesture.keyUp(0, 10L, false))
            assertTrue(target.releaseInvokesDictation(VolumeDownGesture.HOLD_MS))
            assertEquals(pkg == "tap", target.releaseInvokesDictation(100))
        }
        assertEquals(VolumeAction.LOWER_VOLUME, press("excluded", true).action)
        assertEquals(VolumeAction.LOWER_VOLUME, settings.volumeAction("tap", true, true, true))
        assertEquals(VolumeAction.LOWER_VOLUME, settings.copy(volumeEnabled = false)
            .volumeAction("tap", panelVisible = true, recording = true))
    }

    @Test
    fun promptsStartUnassignedAndDeletedSuggestionsStayDeleted() {
        val settings = ModsConfig.decode("{}").dictation
        assertEquals(5, settings.prompts.size)
        assertNull(settings.cleanupFor("app.example"))
        val pkg = "app.example"
        val prompt = settings.prompts.first()
        val assigned = settings.copy(promptAssignments = mapOf(pkg to PromptAssignment(prompt.id, CleanupMode.PREVIEW)))
        assertEquals(prompt to CleanupMode.PREVIEW, assigned.cleanupFor(pkg))
        val removed = assigned.prompts.fold(assigned) { current, item -> current.removePrompt(item.id) }
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(ModsConfig(dictation = removed))).dictation
        assertTrue(restored.prompts.isEmpty())
        assertTrue(restored.promptAssignments.isEmpty())
    }
    @Test
    fun existingRecoverySettingsRequireOptInForAutomaticShizukuStart() {
        val old = ModsConfig.decode("""{"recoveryEnabled":true}""")
        assertTrue(old.recoveryEnabled)
        assertFalse(old.recoveryAutoStartShizuku)
        val updated = old.copy(recoveryAutoStartShizuku = true)
        assertTrue(ModsConfig.decode(ModsConfig.json.encodeToString(updated)).recoveryAutoStartShizuku)
    }

    @Test
    fun automaticTermuxRecoveryIsIndependentOfShizukuRecovery() {
        val old = ModsConfig.decode("""{"recoveryEnabled":true,"recoveryAutoStartShizuku":true}""")
        assertFalse(old.recoveryAutoStartTermux)
        val updated = old.copy(recoveryAutoStartTermux = true)
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(updated))
        assertTrue(restored.recoveryAutoStartTermux)
        assertTrue(restored.recoveryAutoStartShizuku)
    }

    @Test
    fun instantActionsTranscriptionChoiceIsIndependentOfDictation() {
        val legacy = ModsConfig.decode("""{"instantActions":{"enabled":true}}""")
        assertEquals(InstantActionsSettings.LIVE_MODEL, legacy.instantActions.transcriptionModelId)
        val selected = legacy.copy(
            dictation = legacy.dictation.selectFileModel(DictationSettings.GPT_FILE_MODEL).copy(liveTranscription = true),
            instantActions = legacy.instantActions.copy(transcriptionModelId = DictationSettings.GROQ_FILE_MODEL),
        )
        assertEquals(selected, ModsConfig.decode(ModsConfig.json.encodeToString(selected)))
    }

    @Test
    fun protectsTheChatComposerAndHonorsExplicitRoutingChoices() {
        val policy = ModsConfig.decode("""{"instantActions":{"enabled":true}}""").instantActions
        val request = "Open Chrome."
        assertNull(policy.routingInput(request, inAssistantChat = true))
        assertEquals(request, policy.routingInput(request, inAssistantChat = false))
        assertEquals(request, policy.routingInput("Take action, Open Chrome.", inAssistantChat = true))
        assertEquals(request, policy.routingInput("TAKE ACTION Open Chrome.", inAssistantChat = true))
        assertNull(policy.routingInput("Open Chrome. Take action.", inAssistantChat = true))
        assertNull(policy.routingInput("Take action.", inAssistantChat = true))
        assertNull(policy.routingInput("Take actionable steps.", inAssistantChat = true))
        assertNull(policy.routingInput("Hey Mods, Open Chrome.", inAssistantChat = true))
        assertNull(policy.routingInput("Android Mods should open Chrome.", inAssistantChat = true))
        assertEquals(request, policy.copy(protectChatGptComposer = false).routingInput(request, inAssistantChat = true))
        assertNull(policy.copy(requireActionPhrase = true).routingInput(request, inAssistantChat = false))
        assertNull(policy.copy(enabled = false).routingInput("Take action, Open Chrome.", inAssistantChat = true))
    }

    @Test
    fun activationPhraseOptionsPersistAndMatchOnlyTheSelectedPrefix() {
        val base = InstantActionsSettings(requireActionPhrase = true)
        val choices = mapOf(
            ActionPhrase.HEY_MODS to "Hey Mods",
            ActionPhrase.ANDROID_MODS to "Android Mods",
            ActionPhrase.CUSTOM to "Open sesame",
        )
        for ((choice, phrase) in choices) {
            val config = ModsConfig(instantActions = base.copy(actionPhrase = choice, customActionPhrase = "Open sesame"))
            val restored = ModsConfig.decode(ModsConfig.json.encodeToString(config)).instantActions
            assertEquals("clean up the selected text", restored.routingInput("$phrase, clean up the selected text", false))
            assertNull(restored.routingInput("Take action, clean up the selected text", false))
        }
        assertEquals("Open Chrome", base.copy(actionPhrase = ActionPhrase.CUSTOM)
            .routingInput("Take action, Open Chrome", false))
    }

    @Test
    fun liveTranscriptionIsOptInAndPersists() {
        assertFalse(ModsConfig.decode("""{"dictation":{}}""").dictation.liveTranscription)
        val enabled = ModsConfig(dictation = DictationSettings(liveTranscription = true))
        assertTrue(ModsConfig.decode(ModsConfig.json.encodeToString(enabled)).dictation.liveTranscription)
    }

    @Test
    fun liveReplaySpeedDefaultsToOneAndPersists() {
        assertEquals(1, ModsConfig.decode("""{"dictation":{}}""").dictation.liveReplaySpeed)
        val faster = ModsConfig(dictation = DictationSettings(liveReplaySpeed = 2))
        assertEquals(2, ModsConfig.decode(ModsConfig.json.encodeToString(faster)).dictation.liveReplaySpeed)
    }

    @Test
    fun fileModelSelectionPreservesLegacyGroqChoiceAndSavedModels() {
        val legacy = ModsConfig.decode("""{"dictation":{"useGroqForFiles":true}}""")
        assertEquals(DictationSettings.GROQ_FILE_MODEL, legacy.dictation.fileModelId)
        val saved = SavedFileModel("other-model", "whisper-large-v3", FileModelProvider.GROQ)
        val config = legacy.copy(dictation = legacy.dictation.copy(savedFileModels = listOf(saved))
            .selectFileModel(saved.id))
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(config))
        assertEquals(saved.id, restored.dictation.fileModelId)
        assertEquals(listOf(saved), restored.dictation.selectFileModel(DictationSettings.GPT_FILE_MODEL).savedFileModels)
    }

    @Test
    fun exactPhoneCommandsRequireAUniqueKnownTarget() {
        val installed = setOf("chrome", "todoist")
        assertEquals(ActionCommand(InstantAction.OPEN_APP, "Chrome"),
            CommandPhrases.exactDeviceCommand("Open Chrome.", installed))
        assertEquals(ActionCommand(InstantAction.SETTINGS, "wi-fi"),
            CommandPhrases.exactDeviceCommand("Open Wi-Fi settings.", emptySet()))
        assertNull(CommandPhrases.exactDeviceCommand("Open Chrome.", emptySet()))
        assertNull(CommandPhrases.exactDeviceCommand("Open Chrome and see if the website loads.", installed))
        assertNull(CommandPhrases.exactDeviceCommand("Please tell Sam to open Chrome.", installed))
        assertNull(CommandPhrases.exactDeviceCommand("Type this: Open Chrome.", installed))
    }

    @Test
    fun instantActionsRoutesExplicitCommandsAndDefersCorrections() {
        assertEquals(ActionCommand(InstantAction.OPEN_APP, "Chrome"), CommandPhrases.local("Open Chrome."))
        assertEquals(ActionCommand(InstantAction.SETTINGS, "wi-fi"), CommandPhrases.local("Open WiFi settings"))
        assertEquals(ActionCommand(InstantAction.OBSIDIAN, "I called Sam"),
            CommandPhrases.local("Log in Obsidian that I called Sam"))
        assertEquals(ActionCommand(InstantAction.TODOIST, "Call Sam tomorrow"),
            CommandPhrases.local("Todoist, Call Sam tomorrow"))
        assertNull(CommandPhrases.local("Open Chrome, actually open Obsidian"))
        assertNull(CommandPhrases.local("Todoist, don't add anything"))
        assertNull(CommandPhrases.local("I said open Chrome yesterday"))
        assertEquals("Open Chrome.", CommandPhrases.literalText("Type this: Open Chrome."))
        assertNull(CommandPhrases.literalText("Can you type this important text?"))
    }

    @Test
    fun monseyTrailsRoutesResolveOnlyKnownSections() {
        assertEquals("NY-manhattan", MonseyTrailsRoute.fromSpeech("Manhattan.")?.section)
        assertEquals("KJ-kiryas-yoel", MonseyTrailsRoute.fromSpeech("Kiryas Joel")?.section)
        assertEquals("LE-boro-park", MonseyTrailsRoute.fromSpeech("Lakewood Borough Park")?.section)
        assertEquals("NY-boro-park", MonseyTrailsRoute.fromSpeech("Borough Park")?.section)
        assertFalse(InstantAction.MONSEY_TRAILS_ROUTE.acceptsContent("Lakewood"))
        assertFalse(InstantAction.MONSEY_TRAILS_ROUTE.acceptsContent("https://example.org/route"))
    }

    @Test
    fun clarificationCanReturnToTheOriginalDictation() {
        assertTrue(CommandPhrases.requestsOriginalDictation("Just dictate."))
        assertTrue(CommandPhrases.requestsOriginalDictation("No, actually, just type what I said."))
        assertTrue(CommandPhrases.requestsOriginalDictation("I just wanted to do a normal dictation."))
        assertTrue(CommandPhrases.requestsOriginalDictation("Paste my dictation please"))
        assertFalse(CommandPhrases.requestsOriginalDictation("Open Chrome instead"))
        assertFalse(CommandPhrases.requestsOriginalDictation("I said just dictate when I was testing the app"))
    }

    @Test
    fun autoSendTimeoutMigratesMinutesAndPreservesSeconds() {
        assertEquals(300, ModsConfig().dictation.autoSendSeconds)
        assertEquals(0, ModsConfig.decode("""{"dictation":{"autoSendMinutes":0}}""").dictation.autoSendSeconds)
        assertEquals(420, ModsConfig.decode("""{"dictation":{"autoSendMinutes":7}}""").dictation.autoSendSeconds)
        val config = ModsConfig.decode("""{"dictation":{"autoSendMinutes":7,"autoSendSeconds":3}}""")
        assertEquals(3, config.dictation.autoSendSeconds)
        assertEquals(config, ModsConfig.decode(ModsConfig.json.encodeToString(config)))
    }

    @Test
    fun popupCanOverrideEitherAppDefault() {
        val settings = DictationSettings(sendRules = mapOf("md.obsidian" to false))
        assertFalse(settings.sendInto("md.obsidian"))
        assertTrue(settings.sendInto("md.obsidian", popupOverride = true))
        assertTrue(settings.sendInto("com.microsoft.teams"))
        assertFalse(settings.sendInto("com.microsoft.teams", popupOverride = false))
    }

    @Test
    fun existingSettingsPassThroughCallsByDefaultRegardlessOfForegroundApp() {
        val config = ModsConfig.json.decodeFromString<ModsConfig>(
            """{"dictation":{"volumeEnabled":true,"foregroundMedia":false,"volumeRules":{"com.example.chat":"TAP"}}}""",
        ).checked()
        assertEquals(VolumeAction.LOWER_VOLUME, config.dictation.volumeAction("com.example.chat", callAudioActive = true))
        assertEquals(VolumeAction.LOWER_VOLUME, config.dictation.volumeAction(null, callAudioActive = true))
        assertEquals(VolumeAction.TAP, config.dictation.volumeAction("com.example.chat"))
    }

    @Test
    fun callVolumeRuleKeepsTheGlobalShortcutOutsideCalls() {
        val teams = "com.microsoft.teams"
        val settings = DictationSettings(
            volumeEnabled = true,
            singleTap = true,
            volumeRules = mapOf(teams to VolumeAction.LOWER_VOLUME_DURING_CALL),
            preserveCallVolume = false,
        )
        assertEquals(VolumeAction.LOWER_VOLUME, settings.volumeAction(teams, callAudioActive = true))
        assertEquals(VolumeAction.TAP, settings.volumeAction(teams))
        assertEquals(VolumeAction.TAP, settings.volumeAction("com.example.chat", callAudioActive = true))
        assertEquals(VolumeAction.HOLD, settings.copy(singleTap = false).volumeAction(teams))
    }

    @Test
    fun existingDockSettingsGetDefaultsAndKeepExplicitValues() {
        val existing = ModsConfig.json.decodeFromString<ModsConfig>("""{"dictation":{"popupStyle":"DOCK"}}""").checked()
        assertEquals(125, existing.dictation.dockSizePercent)
        assertFalse(existing.dictation.showCloseButton)
        val customized = existing.copy(dictation = existing.dictation.copy(dockSizePercent = 145, showCloseButton = true))
        assertEquals(customized, ModsConfig.json.decodeFromString<ModsConfig>(ModsConfig.json.encodeToString(customized)).checked())
    }

    @Test
    fun onlySubscribedHandlersReceiveAnEventWithHundredsOfInstalledMods() {
        class Fixture(val id: Int, val active: Boolean)
        val installed = (0 until 500).map { Fixture(it, it < 5) }
        val published = installed.filter { it.active }.map { (it.id % 2) to it.id }
        val routing = EventIndex(published)
        assertEquals(listOf(0, 2, 4), routing.listeners(0))
        assertEquals(listOf(1, 3), routing.listeners(1))
        assertTrue(routing.listeners(2).isEmpty())
    }

    @Test
    fun legacyRulesMigrateAndAudioIsKeptByDefault() {
        val rules = """{"overrides":{"one":"TAP","two":"LOWER_VOLUME"}}"""
        val encoded = ModsConfig.json.encodeToString(rules)
        val config = LegacySettings.config(LegacySettings.read(sequenceOf(
            "b;dictate__volume_down_shortcut_enabled;true",
            "s;dictate__volume_down_shortcut_app_rules;$encoded",
        )))
        assertEquals(VolumeAction.TAP, config.dictation.volumeAction("one"))
        assertEquals(VolumeAction.LOWER_VOLUME, config.dictation.volumeAction("two"))
        assertTrue(config.dictation.saveAudio)
        assertFalse(LegacySettings.config(mapOf("dictate__history_audio_retention" to "false")).dictation.saveAudio)
    }

    @Test
    fun rejectsMigratingAnUnsupportedProviderToOpenAi() {
        assertNull(LegacySettings.provider(mapOf("dictate__transcription_provider_id" to "local")))
    }

    @Test
    fun keyReleaseDoesNotRepeatAnAlreadyHandledHold() {
        val gesture = VolumeDownGesture()
        val time = 45L
        assertEquals(VolumeDownGesture.Down.STARTED, gesture.keyDown(0, time, false,
            VolumeDownGesture.Target("com.example", VolumeAction.HOLD)))
        assertTrue(gesture.takeHold(0, time))
        assertFalse(gesture.takeHold(0, time))
        assertEquals(VolumeDownGesture.Up.CONSUMED, gesture.keyUp(0, time, false))
    }

    @Test
    fun extendedHoldIsConsumedOnceAndOnlyWhileHeldWithoutAChord() {
        val gesture = VolumeDownGesture()
        val target = VolumeDownGesture.Target("com.example", VolumeAction.TAP, opensQuickActions = true)
        gesture.keyDown(0, 10L, false, target)
        assertTrue(gesture.takeHold(0, 10L))
        assertTrue(gesture.takeExtendedHold(0, 10L))
        assertFalse(gesture.takeExtendedHold(0, 10L))
        assertEquals(VolumeDownGesture.Up.CONSUMED, gesture.keyUp(0, 10L, false))
        assertFalse(gesture.takeExtendedHold(0, 10L))

        gesture.keyDown(0, 20L, false, target)
        assertTrue(gesture.takeHold(0, 20L))
        gesture.chordKey(0, 24, true)
        gesture.chordKey(0, 24, false)
        assertFalse(gesture.takeExtendedHold(0, 20L))
        assertEquals(VolumeDownGesture.Up.CONSUMED, gesture.keyUp(0, 20L, false))
    }

    @Test
    fun volumeOnlyTapLowersVolumeAndExtendedHoldOpensQuickActions() {
        val gesture = VolumeDownGesture()
        val target = VolumeDownGesture.Target(
            "com.google.android.apps.messaging", VolumeAction.LOWER_VOLUME, opensQuickActions = true,
        )
        assertEquals(VolumeDownGesture.Down.STARTED, gesture.keyDown(0, 10L, false, target))
        assertFalse(gesture.takeHold(0, 10L))
        assertEquals(VolumeDownGesture.Up.TAP, gesture.keyUp(0, 10L, false))
        assertFalse(target.releaseInvokesDictation(100))

        assertEquals(VolumeDownGesture.Down.STARTED, gesture.keyDown(0, 200L, false, target))
        assertEquals(VolumeDownGesture.Down.REPEAT, gesture.keyDown(0, 200L, true, null))
        assertFalse(gesture.takeHold(0, 200L))
        assertTrue(gesture.takeExtendedHold(0, 200L))
        assertEquals(VolumeDownGesture.Up.CONSUMED, gesture.keyUp(0, 200L, false))
    }

    @Test
    fun anActiveDictationCanStopOnReleaseOrKeepRecordingDuringQuickActions() {
        val gesture = VolumeDownGesture()
        val target = VolumeDownGesture.Target(
            "com.example", VolumeAction.HOLD, opensQuickActions = true, activeRunId = 42,
        )
        gesture.keyDown(0, 10L, false, target)
        assertFalse(gesture.takeHold(0, 10L))
        assertFalse(target.releaseInvokesDictation(100))
        assertTrue(target.releaseInvokesDictation(VolumeDownGesture.HOLD_MS))
        assertEquals(VolumeDownGesture.Up.TAP, gesture.keyUp(0, 10L, false))

        gesture.keyDown(0, 1000L, false, target)
        assertTrue(gesture.takeExtendedHold(0, 1000L))
        assertEquals(VolumeDownGesture.Up.CONSUMED, gesture.keyUp(0, 1000L, false))
    }

    @Test
    fun onlyWhatsAppAcceptsActiveMediaWithHiddenControls() {
        assertTrue(InAppPlayback.acceptsMediaWithoutControls("com.whatsapp"))
        assertTrue(InAppPlayback.acceptsMediaWithoutControls("com.whatsapp.w4b"))
        assertFalse(InAppPlayback.acceptsMediaWithoutControls("com.whatsapp.other"))
        assertFalse(InAppPlayback.acceptsMediaWithoutControls(InAppPlayback.GOOGLE_MESSAGES))
        assertFalse(InAppPlayback.acceptsMediaWithoutControls("org.telegram.messenger"))
    }

    @Test
    fun inAppPlaybackFallbackUsesPauseControlsInMessagingApps() {
        assertTrue(InAppPlayback.checksControls("com.google.android.apps.messaging"))
        assertTrue(InAppPlayback.checksControls("com.microsoft.teams"))
        assertTrue(InAppPlayback.checksControls("org.telegram.messenger"))
        assertTrue(InAppPlayback.checksControls("com.whatsapp"))
        assertFalse(InAppPlayback.checksControls("com.example.other"))

        assertTrue(InAppPlayback.isPauseControl("Pause voice message", null, false))
        assertTrue(InAppPlayback.isPauseControl(" Pause ", null, false))
        assertTrue(InAppPlayback.isPauseControl(null, "Pause audio", true))
        assertFalse(InAppPlayback.isPauseControl(null, "Pause", false))
        assertFalse(InAppPlayback.isPauseControl("Play voice message", null, true))
        assertFalse(InAppPlayback.isPauseControl("Please pause for now", null, true))
    }

    @Test
    fun googleMessagesAudioAttachmentBypassesDictationOnlyWhilePlaying() {
        assertTrue(InAppPlayback.isPauseControl("Pause audio attachment", null, false))
        assertFalse(InAppPlayback.isPauseControl("Play audio attachment", null, false))
        assertFalse(InAppPlayback.isPauseControl(null, "Pause audio attachment", false))
    }

    @Test
    fun googleMessagesPlaybackLabelCanBeOnAnIconWithoutItsClickAction() {
        fun matches(description: String, packageName: String = InAppPlayback.GOOGLE_MESSAGES) =
            InAppPlayback.isAttachedVoiceNotePlaying(packageName, description)

        assertTrue(matches("Pause audio attachment"))
        assertTrue(matches("Pause audio attachment, Voice message"))
        assertFalse(matches("Play audio attachment, Voice message"))
        assertFalse(matches("Pause audio attachment", "com.example.other"))
    }
}
