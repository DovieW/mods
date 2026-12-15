package com.doview.androidmods.core

enum class ActionDomain(val id: String, val title: String, val decisionDescription: String) {
    DICTATION(
        "dictation", "Dictation",
        "Words the speaker wants typed in the current app. Includes ordinary messages, questions addressed " +
            "to their recipient, quoted commands, and discussion about something the speaker might do later.",
    ),
    TODOIST(
        "todoist", "Todoist",
        "The speaker wants a new task or reminder in Todoist. A request that only opens Todoist belongs to " +
            "Android.",
    ),
    OBSIDIAN(
        "obsidian", "Obsidian",
        "The speaker wants to append text to today's Obsidian daily note file text in a named vault or note, find existing notes, or copy an Obsidian note link.",
    ),
    ANDROID(
        "android", "Android",
        "The speaker wants to launch a named installed app, open a supported Android settings page, " +
            "rewrite highlighted text in the active editor, or open Monsey Trails route information. " +
            "Launching Todoist, Obsidian, or ChatGPT by name alone also belongs here.",
    ),
    CHATGPT(
        "chatgpt", "ChatGPT",
        "The speaker explicitly asks to start a new ChatGPT chat, draft a request for ChatGPT, open Images, " +
            "start live Voice, open Dots or Codex Remote, or attach a screenshot or clipboard image to a ChatGPT " +
            "draft. Ordinary text dictated into ChatGPT belongs to dictation. Searching previous chats is unavailable.",
    ),
    ASSISTANT(
        "assistant", "Ask AI",
        "The speaker wants Android Mods itself to answer, explain, or look up a question. The request may " +
            "announce who should answer before stating the question. Ordinary questions for the current app or " +
            "another person belong to dictation.",
    ),
    CANCEL(
        "cancel", "Canceled",
        "The speaker explicitly wants to cancel this recording or the current voice action.",
    ),
    NEEDS_CONTEXT(
        "needs_context", "Needs more context",
        "The speaker is asking Android Mods to do something, but the available words leave out a detail needed " +
            "to choose a destination. Choose Dictation for words intended for the current app or another person.",
    ),
}

enum class InstantAction(
    val id: String,
    val domain: ActionDomain,
    val title: String,
    val summary: String,
    val decisionDescription: String,
    val hasDirectIntegration: Boolean = true,
    val requiresContent: Boolean = true,
    val experimental: Boolean = false,
) {
    TODOIST(
        "create_task", ActionDomain.TODOIST, "Todoist task", "Create a task or reminder.",
        "Choose when the speaker asks to add a new task or reminder in Todoist. Preserve the action to take, " +
            "due date or time, project, labels, and priority if spoken. Requests to open Todoist, read its " +
            "tasks, or edit an existing task do not create a task.",
    ),
    OBSIDIAN(
        "append_daily", ActionDomain.OBSIDIAN, "Daily note", "Append to today's Obsidian note.",
        "Choose when the speaker asks to record, log, or append spoken content in today's Obsidian daily " +
            "note. Keep the content they want saved. Searching, opening a specific note, replacing existing " +
            "content, or creating a separately named note does not use this action.",
    ),
    SEARCH_OBSIDIAN(
        "search_notes", ActionDomain.OBSIDIAN, "Search Obsidian", "Find matching notes across your connected vaults.",
        "Choose when the speaker asks to find existing notes or look up something they wrote in Obsidian. Use the " +
            "topic, useful search terms, requested tag, or note title. A request to save text in the daily note belongs to " +
            "the daily note action.",
    ),
    FILE_OBSIDIAN(
        "file_in_vault", ActionDomain.OBSIDIAN, "File in Obsidian vault",
        "Review text and pick a note in a connected vault.",
        "Choose when the speaker asks to file, capture, or append specific text in a named Obsidian vault or note. " +
            "Preserve exactly what they want filed. This prepares a draft and asks the user to confirm the destination. " +
            "A request for today's daily note uses the daily note action.",
    ),
    COPY_OBSIDIAN_LINK(
        "copy_note_link", ActionDomain.OBSIDIAN, "Copy Obsidian note link", "Pick a note and copy its Obsidian link.",
        "Choose when the speaker explicitly requests a link to a named Obsidian note, optionally in a named vault. " +
            "This opens matching notes so they can pick the link. Reading, editing, or opening a note is a different action.",
    ),
    OPEN_APP(
        "open_app", ActionDomain.ANDROID, "Open app", "Launch an installed Android app.",
        "Choose when the speaker asks to open or launch a named installed app, including Todoist, Obsidian, " +
            "or ChatGPT. Opening an app uses its name only. A request for a specific supported action inside it, " +
            "or for an Android settings page, belongs to that action.",
    ),
    SETTINGS(
        "settings", ActionDomain.ANDROID, "Open settings", "Open Android settings or a supported page.",
        "Choose when the speaker asks to open Android Settings or its Wi-Fi, Bluetooth, Display, Sound, or " +
            "Battery page. This opens a page. Requests to change a setting, toggle a radio, adjust volume, or " +
            "open an app's settings are outside its scope.",
    ),
    REWRITE_SELECTION(
        "rewrite_selection", ActionDomain.ANDROID, "Rewrite selected text",
        "Replace highlighted text in the current editor using the action details model.",
        "Choose when the speaker asks Android Mods to edit, polish, shorten, or restyle text they have highlighted. " +
            "Content is the optional editing instruction. With no style requested, polish for clarity. " +
            "Requests addressed to a chat recipient or discussions about building a rewrite feature are ordinary dictation.",
        requiresContent = false,
    ),
    MONSEY_TRAILS_ROUTE(
        "monsey_trails_route", ActionDomain.ANDROID, "Monsey Trails route",
        "Open the operator’s route and stop information in the browser.",
        "Choose when the speaker explicitly asks Android Mods to open or show the route or stops for Monsey Trails, " +
            "KJ Express, or Lakewood Express. Return one of these route names as content: ${MonseyTrailsRoute.routeNames}. " +
            "Ask for the route when the name is missing or ambiguous. Opening only the Monseytrail app belongs to Open app. " +
            "This action opens published routes and stops. Requests for a live vehicle, departure time, or ticket are outside its scope.",
    ),
    CHATGPT_NEW_CHAT(
        "chatgpt_new_chat", ActionDomain.CHATGPT, "ChatGPT new chat", "Start a chat, optionally with a draft.",
        "Choose when the speaker explicitly asks for a fresh ChatGPT conversation or asks to give ChatGPT a " +
            "regular prompt. A request for ChatGPT to search the web also uses a new chat. Keep the search " +
            "request in the draft. Use the dedicated action for a named ChatGPT tool. Ordinary dictation into " +
            "ChatGPT and searches of past chats do not use this action. The prompt stays a draft.",
        requiresContent = false,
    ),
    CHATGPT_IMAGE(
        "chatgpt_image", ActionDomain.CHATGPT, "ChatGPT Images", "Open ChatGPT's image creation tool.",
        "Choose when the speaker wants to open ChatGPT's image creation tool. This opens the tool without " +
            "a draft. When the speaker provides an actual image prompt they want drafted, use ChatGPT new chat " +
            "with their image generation request instead. Attaching an existing picture uses the image sharing action.",
        requiresContent = false,
        experimental = true,
    ),
    CHATGPT_RESEARCH(
        "chatgpt_research", ActionDomain.CHATGPT, "Deep Research", "Open ChatGPT's Deep Research tool.",
        "Choose when the speaker asks for ChatGPT's Deep Research feature or explicitly requests a Deep " +
            "Research report in ChatGPT. Preserve the research question, scope, and any constraints as a draft. " +
            "An ordinary web lookup or current-information question for ChatGPT uses a regular new chat.",
        hasDirectIntegration = false,
    ),
    CHATGPT_VOICE(
        "chatgpt_voice", ActionDomain.CHATGPT, "ChatGPT Voice", "Start a live voice conversation in ChatGPT.",
        "Choose when the speaker explicitly wants to start ChatGPT Voice or talk live with ChatGPT. It opens " +
            "the microphone so they can speak there. Speaking a prompt to dictate into ChatGPT is still text " +
            "input, and ChatGPT Voice takes no draft prompt.",
        requiresContent = false,
        experimental = true,
    ),
    CHATGPT_DOTS(
        "chatgpt_dots", ActionDomain.CHATGPT, "ChatGPT Dots", "Open your current Dot in ChatGPT.",
        "Choose when the speaker wants to open Dots or their current Dot conversation in ChatGPT. " +
            "This opens the current Dot. It cannot select a different Dot by name or send a message.",
        requiresContent = false,
        experimental = true,
    ),
    CHATGPT_CODEX(
        "chatgpt_codex", ActionDomain.CHATGPT, "Codex Remote", "Open Codex Remote in ChatGPT.",
        "Choose when the speaker wants to open Codex Remote or switch to the Codex area of the ChatGPT app. " +
            "This opens the Codex view. It cannot pick a host or a thread, or send a Codex task.",
        requiresContent = false,
        experimental = true,
    ),
    CHATGPT_SHARE_IMAGE(
        "chatgpt_share_image", ActionDomain.CHATGPT, "Share an image with ChatGPT",
        "Attach the latest screenshot or clipboard image to a ChatGPT draft.",
        "Choose only when the speaker explicitly asks to share or attach an existing screenshot or clipboard " +
            "image to ChatGPT. Return screenshot for their latest screenshot or clipboard for their current " +
            "clipboard image. Ask which source if unspecified. This opens a draft with the attachment. " +
            "It cannot access a named file, paste into a specific conversation, or submit the draft.",
    ),
    ANSWER_QUESTION(
        "answer_question", ActionDomain.ASSISTANT, "Ask AI", "Get an answer in the dictation popup.",
        "Choose when the speaker clearly wants the AI in Android Mods to answer, explain, or look something " +
            "up now. Natural ways of addressing the assistant are valid, including stating that a question is " +
            "for AI before asking it. An ordinary question for the current app, a quoted request, a discussion " +
            "about AI, or a request directed at another named app does not use Ask AI.",
    );

    fun acceptsContent(content: String): Boolean = content.length <= 3000 && when (this) {
        CHATGPT_SHARE_IMAGE -> content == "screenshot" || content == "clipboard"
        MONSEY_TRAILS_ROUTE -> MonseyTrailsRoute.fromSpeech(content) != null
        FILE_OBSIDIAN -> ObsidianRequest.decode(content)?.text?.isNotBlank() == true
        COPY_OBSIDIAN_LINK -> ObsidianRequest.decode(content)?.note?.isNotBlank() == true
        else -> !requiresContent || content.isNotBlank()
    }
}

data class ActionCommand(val action: InstantAction, val content: String)

object CommandPhrases {
    val settingsPages = setOf("settings", "wi-fi", "bluetooth", "display", "sound", "battery")
    private val open = Regex("^(?:please\\s+)?(?:open|launch|start)\\s+(.+)$", RegexOption.IGNORE_CASE)
    private val explicit = mapOf(
        InstantAction.TODOIST to Regex(
            "^(?:todoist[,:]?\\s+|(?:add (?:a )?task (?:to|in)|remind me in) todoist[,:]?\\s+)(.+)$",
            RegexOption.IGNORE_CASE,
        ),
        InstantAction.OBSIDIAN to Regex(
            "^(?:obsidian[,:]?\\s+|(?:log|note|append)(?: this)? (?:in|to) obsidian(?: that)?[,:]?\\s+)(.+)$",
            RegexOption.IGNORE_CASE,
        ),
    )
    private val revision = Regex(
        "\\b(?:actually|instead|change that|forget that|never mind|don['’]t|do not|cancel that)\\b|\\bno,",
        RegexOption.IGNORE_CASE,
    )
    private val quoted = Regex("\\b(?:said|says|saying)\\b", RegexOption.IGNORE_CASE)
    private val literal = Regex("^(?:type this|dictate this|just type)[,:]\\s*(.+)$", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
    private val originalDictation = Regex(
        "(?:(?:no|actually|please|just)[,\\s]+)*(?:dictate(?: (?:it|this|that))?|" +
            "(?:type|paste) (?:it|this|that|my dictation|the original text|what I said)|" +
            "(?:(?:this|that) (?:is|was) |I (?:just )?(?:want|wanted) (?:to do )?)?" +
            "(?:a )?(?:normal|regular|plain) dictation)(?:[,\\s]+please)?",
        RegexOption.IGNORE_CASE,
    )

    fun addressedCommand(text: String, phrase: String): String? {
        if (phrase.isBlank()) return null
        val words = phrase.trim().split(Regex("""\s+""")).joinToString("""[,\s]+""") { Regex.escape(it) }
        return Regex("""^$words[\s,:.!?—–-]+(.+)$""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
            .matchEntire(text.trim())
            ?.groupValues?.get(1)?.trim()?.takeIf { command -> command.any(Char::isLetterOrDigit) }
    }

    fun literalText(text: String): String? = literal.matchEntire(text.trim())?.groupValues?.get(1)?.trim()
        ?.takeIf(String::isNotBlank)

    fun requestsOriginalDictation(reply: String): Boolean = originalDictation.matches(reply.trim().trimEnd('.', '!', '?'))

    fun signalsRevision(text: String): Boolean = revision.containsMatchIn(text)

    fun exactDeviceCommand(text: String, installed: Set<String>): ActionCommand? {
        val command = local(text) ?: return null
        return command.takeIf {
            it.action == InstantAction.SETTINGS ||
                it.action == InstantAction.OPEN_APP && it.content.lowercase() in installed
        }
    }

    fun setting(text: String): String? {
        val name = text.lowercase().trim().removeSuffix(" settings")
            .replace("wifi", "wi-fi").replace("wi fi", "wi-fi")
        return name.takeIf { it in settingsPages }
    }

    fun local(text: String): ActionCommand? {
        val input = text.trim().trimEnd('.', '!', '?')
        if (revision.containsMatchIn(input) || quoted.containsMatchIn(input)) return null
        val openTarget = open.matchEntire(input)?.groupValues?.get(1)?.trim()
        if (openTarget != null) {
            setting(openTarget)?.let { return ActionCommand(InstantAction.SETTINGS, it) }
            return ActionCommand(InstantAction.OPEN_APP, openTarget)
        }
        for ((action, pattern) in explicit) {
            val payload = pattern.matchEntire(input)?.groupValues?.get(1) ?: continue
            return ActionCommand(action, payload)
        }
        return null
    }

    fun preview(text: String): InstantAction? {
        if (revision.containsMatchIn(text)) return null
        local(text)?.let { return it.action }
        val first = text.trimStart().substringBefore(' ').trimEnd(',', ':', '.').lowercase()
        return when (first) {
            "todoist" -> InstantAction.TODOIST
            "obsidian" -> InstantAction.OBSIDIAN
            else -> null
        }
    }
}
