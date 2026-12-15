package com.doview.androidmods.core


/** Pairs each consumed key down with its release and runs at most one action per press. */
class VolumeDownGesture {
    enum class Down { STARTED, REPEAT, PASSTHROUGH }
    enum class Up { TAP, CONSUMED, PASSTHROUGH }

    data class Target(
        val packageName: String?,
        val action: VolumeAction,
        val opensQuickActions: Boolean = false,
        val activeRunId: Int? = null,
    ) {
        val defersDictation get() = opensQuickActions && activeRunId != null

        fun releaseInvokesDictation(heldMillis: Long) = action == VolumeAction.TAP ||
            (action == VolumeAction.HOLD && defersDictation && heldMillis >= HOLD_MS)
    }

    private data class Press(
        val downTime: Long,
        val target: Target,
        var holdPending: Boolean = true,
        var extendedPending: Boolean = true,
    )

    private val presses = mutableMapOf<Int, Press>()
    private val chordKeys = mutableSetOf<Pair<Int, Int>>()

    fun keyDown(deviceId: Int, downTime: Long, repeat: Boolean, target: Target?): Down {
        if (presses[deviceId]?.downTime == downTime) return Down.REPEAT
        if (repeat) return Down.PASSTHROUGH
        presses.remove(deviceId)
        if (target == null || chordKeys.isNotEmpty()) return Down.PASSTHROUGH

        presses[deviceId] = Press(downTime, target)
        return Down.STARTED
    }

    fun targetFor(deviceId: Int, downTime: Long): Target? =
        presses[deviceId]?.takeIf { it.downTime == downTime }?.target

    /** Called by the timer. A release, a chord, or an earlier timer can already have handled it. */
    fun takeHold(deviceId: Int, downTime: Long): Boolean {
        val press = presses[deviceId]?.takeIf { it.downTime == downTime && it.holdPending } ?: return false
        if (press.target.action == VolumeAction.LOWER_VOLUME || press.target.defersDictation) return false
        press.holdPending = false
        return true
    }

    fun takeExtendedHold(deviceId: Int, downTime: Long): Boolean {
        val press = presses[deviceId]?.takeIf { it.downTime == downTime && it.extendedPending } ?: return false
        if (!press.target.opensQuickActions) return false
        press.extendedPending = false
        press.holdPending = false
        return true
    }

    fun keyUp(deviceId: Int, downTime: Long, cancelled: Boolean): Up {
        val press = presses[deviceId]?.takeIf { it.downTime == downTime } ?: return Up.PASSTHROUGH
        presses.remove(deviceId)
        return if (press.holdPending && !cancelled) Up.TAP else Up.CONSUMED
    }

    fun chordKey(deviceId: Int, keyCode: Int, down: Boolean) {
        val key = deviceId to keyCode
        if (down) {
            chordKeys.add(key)
            presses.values.forEach {
                it.holdPending = false
                it.extendedPending = false
            }
        } else {
            chordKeys.remove(key)
        }
    }

    fun hasOtherKeyDown(keyCode: Int): Boolean = presses.isNotEmpty() || chordKeys.any { it.second != keyCode }

    fun hasConsumedPresses() = presses.isNotEmpty()

    fun clear() {
        presses.clear()
        chordKeys.clear()
    }

    companion object {
        const val HOLD_MS = 550L
        const val EXTENDED_HOLD_MS = 1200L
    }
}
