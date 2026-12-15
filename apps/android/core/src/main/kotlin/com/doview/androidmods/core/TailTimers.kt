package com.doview.androidmods.core

import kotlinx.serialization.Serializable

@Serializable
data class TailSettings(
    val enabled: Boolean = false,
    val reconnect: Boolean = false,
    val minutes: Int = 60,
)

enum class VpnState { CONNECTED, DOWN, OTHER, UNAVAILABLE }

enum class TailAction { CHECK, DEFER, PAUSE, CONNECT, ARM, EXTEND, CLEAR, CANCEL }

data class TailCommand(
    val action: TailAction = TailAction.CHECK,
    val minutes: Int = 0,
    val token: Long = 0,
    val lan: Boolean = false,
)

@Serializable
data class TailTimers(
    val reconnectAt: Long = 0,
    val paused: Boolean = false,
    val attempted: Boolean = false,
    val exitAt: Long = 0,
    val lan: Boolean = false,
    val revision: Long = 0,
    val exitRevision: Long = 0,
)

data class TailResult(val timers: TailTimers, val connect: Boolean, val clear: Boolean)

fun TailTimers.advance(
    config: TailSettings, vpn: VpnState, internet: Boolean, now: Long, command: TailCommand = TailCommand(),
): TailResult {
    if (!config.enabled) return TailResult(TailTimers(), false, false)
    var next = this
    val auto = config.reconnect && vpn != VpnState.CONNECTED
    if (!auto) next = next.copy(reconnectAt = 0, paused = false, attempted = false)
    else if (!paused && !attempted && reconnectAt == 0L && vpn == VpnState.DOWN) {
        next = next.copy(reconnectAt = now + config.minutes * 60_000L)
    }
    val duration = command.minutes * 60_000L
    val timed = command.minutes in 1..10_080
    val valid = command.token == 0L || command.token == revision
    val exitValid = command.token == 0L || command.token == exitRevision
    when (command.action) {
        TailAction.DEFER -> if (valid && auto && timed) {
            next = next.copy(reconnectAt = now + duration, paused = false, attempted = false)
        }
        TailAction.PAUSE -> if (valid && auto) next = next.copy(paused = true, reconnectAt = 0, attempted = false)
        TailAction.CONNECT -> if (valid && auto && vpn == VpnState.DOWN) {
            next = next.copy(reconnectAt = now, paused = false, attempted = false)
        }
        TailAction.ARM -> if (timed && exitAt == 0L) next = next.copy(exitAt = now + duration, lan = command.lan)
        TailAction.EXTEND -> if (exitValid && timed && exitAt > 0) next = next.copy(exitAt = maxOf(exitAt, now) + duration)
        TailAction.CANCEL -> if (exitValid) next = next.copy(exitAt = 0)
        TailAction.CLEAR -> if (exitValid && exitAt > 0) next = next.copy(exitAt = now)
        TailAction.CHECK -> Unit
    }
    val connect = next.reconnectAt in 1..now && vpn == VpnState.DOWN && internet
    if (connect) next = next.copy(reconnectAt = 0, attempted = true)
    val clear = next.exitAt in 1..now && vpn != VpnState.UNAVAILABLE
    if (clear) next = next.copy(exitAt = 0)
    if (next.reconnectAt != reconnectAt || next.attempted != attempted || next.paused != paused)
        next = next.copy(revision = maxOf(now, revision + 1))
    if (next.exitAt != exitAt) next = next.copy(exitRevision = maxOf(now, exitRevision + 1))
    return TailResult(next, connect, clear)
}
