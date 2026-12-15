package com.doview.androidmods.phonecontrol

internal enum class PhoneControlPhase {
    PREPARING, READY, ACTIVE, WORKING, PAUSE_REQUESTED, PAUSED,
    MESSAGE, PERMISSION, ACKNOWLEDGED, APPROVED, DECLINED, FINISHED,
}

internal class PhoneControlSession(private val clock: () -> Long) {
    enum class PromptKind { MESSAGE, PERMISSION }

    data class Prompt(val kind: PromptKind, val text: String, val answered: Boolean? = null) {
        val phase get() = when (answered) {
            null -> if (kind == PromptKind.MESSAGE) PhoneControlPhase.MESSAGE else PhoneControlPhase.PERMISSION
            true -> if (kind == PromptKind.MESSAGE) PhoneControlPhase.ACKNOWLEDGED else PhoneControlPhase.APPROVED
            false -> PhoneControlPhase.DECLINED
        }
    }

    data class Session(
        val id: String,
        val purpose: String,
        val seconds: Int,
        val readyAt: Long,
        val expiresAt: Long,
        val started: Boolean = false,
        val step: String? = null,
        val paused: Boolean = false,
        val standalone: PromptKind? = null,
        val prompt: Prompt? = null,
    ) {
        fun phase(now: Long) = when {
            paused && step != null -> PhoneControlPhase.PAUSE_REQUESTED
            paused -> PhoneControlPhase.PAUSED
            step != null -> PhoneControlPhase.WORKING
            prompt != null -> prompt.phase
            standalone != null && started -> PhoneControlPhase.FINISHED
            started -> PhoneControlPhase.ACTIVE
            now < readyAt -> PhoneControlPhase.PREPARING
            else -> PhoneControlPhase.READY
        }
    }

    private var session: Session? = null
    val current: Session?
        get() = session?.takeIf { it.expiresAt > clock() }

    fun begin(id: String, purpose: String, seconds: Int): String {
        val existing = current
        if (existing != null) return if (existing.id == id) state(existing) else "busy"
        val now = clock()
        session = Session(id, purpose, seconds, now + NOTICE_MS, now + IDLE_MS)
        return "preparing"
    }

    fun status(id: String): String {
        val owned = owned(id) ?: return unowned()
        if (owned.step == null) session = owned.copy(expiresAt = clock() + IDLE_MS)
        return state(owned)
    }

    fun request(id: String, kind: PromptKind, text: String): String {
        val existing = current
        val now = clock()
        val prompt = Prompt(kind, text)
        if (existing == null) {
            session = Session(id, text, 0, now, now + IDLE_MS, standalone = kind, prompt = prompt)
            return prompt.phase.name.lowercase()
        }
        if (existing.id != id || existing.standalone != null || existing.prompt?.let { it.answered == null } == true) {
            return "busy"
        }
        if (existing.step != null || existing.paused) return state(existing)
        session = existing.copy(prompt = prompt, expiresAt = now + IDLE_MS)
        return prompt.phase.name.lowercase()
    }

    fun answer(id: String, allow: Boolean) {
        val owned = owned(id) ?: return
        val prompt = owned.prompt ?: return
        if (prompt.answered != null || (!allow && prompt.kind == PromptKind.MESSAGE)) return
        session = owned.copy(prompt = prompt.copy(answered = allow), expiresAt = clock() + IDLE_MS)
    }

    fun claim(id: String, step: String): String {
        val owned = owned(id) ?: return unowned()
        val now = clock()
        val phase = owned.phase(now)
        val allowed = when (phase) {
            PhoneControlPhase.READY, PhoneControlPhase.ACTIVE, PhoneControlPhase.APPROVED -> true
            PhoneControlPhase.ACKNOWLEDGED -> owned.standalone == null && now >= owned.readyAt
            else -> false
        }
        if (!allowed) return state(owned)
        session = owned.copy(step = step, started = true, expiresAt = now + STEP_MS, prompt = null)
        return "claimed"
    }

    fun complete(id: String, step: String): String {
        val owned = owned(id) ?: return unowned()
        if (owned.step != step) return "wrong_step"
        val done = owned.copy(step = null, expiresAt = clock() + IDLE_MS)
        session = done
        return state(done)
    }

    fun end(id: String): String {
        val owned = owned(id) ?: return unowned()
        if (owned.step != null) return state(owned)
        clear()
        return "ended"
    }

    fun pause(id: String) {
        val owned = owned(id) ?: return
        session = owned.copy(paused = true, expiresAt = if (owned.step != null) owned.expiresAt else clock() + IDLE_MS)
    }

    fun resume(id: String) {
        val owned = owned(id) ?: return
        if (owned.phase(clock()) == PhoneControlPhase.PAUSED) {
            session = owned.copy(
                paused = false, started = owned.standalone != null && owned.started,
                readyAt = clock() + NOTICE_MS, expiresAt = clock() + IDLE_MS,
            )
        }
    }

    fun clear() { session = null }

    private fun owned(id: String) = current?.takeIf { it.id == id }
    private fun unowned() = if (current == null) "idle" else "busy"
    private fun state(value: Session) = value.phase(clock()).name.lowercase()

    companion object {
        private const val NOTICE_MS = 2_500L
        private const val IDLE_MS = 120_000L
        private const val STEP_MS = 60_000L
    }
}
