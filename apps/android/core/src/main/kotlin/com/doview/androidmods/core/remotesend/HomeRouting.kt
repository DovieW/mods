package com.doview.androidmods.core.remotesend

// Age at the receiver is sampled after the second press. Account for the
// whole observed round trip without assuming the machines' wall clocks agree.
data class ActivitySample(
    val device: String, val ageMs: Long, val mode: Int, val work: String? = null,
    val startMs: Long = 0, val endMs: Long = 0,
) {
    val earliestAge get() = ageMs - endMs
    val latestAge get() = ageMs - startMs
}

sealed interface HomeRoute {
    data object Search : HomeRoute
    data object Hold : HomeRoute
    data class Desktop(val device: String, val enter: Boolean, val via: String? = null) : HomeRoute
}

fun homeRoute(samples: List<ActivitySample?>, allowSearch: Boolean = true): HomeRoute {
    val all = samples.filterNotNull()
    if (samples.isEmpty() || samples.size != all.size || all.distinctBy { it.device }.size != all.size ||
        all.any { it.ageMs < 0 || it.startMs !in 0..it.endMs || it.mode !in setOf(0, 1, 2, 3, 4, 10, 11) }
    ) return HomeRoute.Hold
    val recent = all.filter { it.earliestAge < 600_000 }
    if (recent.isEmpty()) return if (allowSearch) HomeRoute.Search else HomeRoute.Hold
    // A bound RDP client and the corresponding remote session see the same input.
    val clients = recent.filter { it.mode == 4 }
    val candidates = recent.filterNot { pc ->
        pc.mode in 10..11 && clients.count { it.work == pc.device } == 1
    }
    val winner = candidates.minBy { it.earliestAge }
    if (winner.latestAge >= 600_000 || candidates.any {
        it != winner && it.earliestAge <= winner.latestAge + 180
    }) return HomeRoute.Hold
    return when (winner.mode) {
        2, 3 -> HomeRoute.Desktop(winner.device, winner.mode == 3)
        4 -> {
            val work = recent.singleOrNull { it.device == winner.work && it.mode in 10..11 }
                ?: return HomeRoute.Hold
            if (work.latestAge >= 600_000 || clients.count { it.work == work.device } != 1) HomeRoute.Hold
            else HomeRoute.Desktop(work.device, work.mode == 11, winner.device)
        }
        else -> HomeRoute.Hold
    }
}

class HomeAttempt {
    var committed = false
        private set
    fun commit() {
        check(!committed)
        committed = true
    }
    fun canRetry(verifiedRejection: Boolean) = !committed || verifiedRejection
}

// A phone connected directly over RDP never participates in the Home election.
// Only an authenticated recent Windows RDP ticket can authorize delivery.
fun phoneRdpRoute(samples: List<ActivitySample>): HomeRoute {
    val pc = samples.singleOrNull() ?: return HomeRoute.Hold
    if (pc.mode !in 10..11 || pc.startMs !in 0..pc.endMs || pc.ageMs < 0 ||
        pc.latestAge >= 600_000) return HomeRoute.Hold
    return HomeRoute.Desktop(pc.device, pc.mode == 11)
}

const val WINDOWS_APP = "com.microsoft.rdc.androidx"

fun phoneRdpSurface(pkg: String, visible: Set<String>): Boolean =
    pkg == WINDOWS_APP && ("renderView" in visible || "bbar_keyboard" in visible) &&
        visible.none { it in setOf("connectDialog", "connect_cancel_button", "connect_progress_bar",
            "sessionSwitcherLayout", "disconnect_all_btn") }

// A fresh local paste may be requested only before remote dispatch or after a
// verified failure. Only an offline receiver allows automatic local insertion.
enum class RdpFallback { NONE, ASK, AUTOMATIC }

fun rdpFallback(live: Boolean, retryable: Boolean, offline: Boolean): RdpFallback = when {
    !live || !retryable -> RdpFallback.NONE
    offline -> RdpFallback.AUTOMATIC
    else -> RdpFallback.ASK
}

// One recording owns this choice. A local override must skip even the focus probe.
class RdpDestination(private val paired: Boolean) {
    var keyboard = !paired
        private set
    var canSwitch = paired
        private set

    fun switch() {
        if (canSwitch) keyboard = !keyboard
    }

    fun lock() {
        canSwitch = false
    }
}
