package com.doview.androidmods.homewifi

internal class HomeWifiJoin<T>(private val homeSsid: String) {
    private val homeNetworks = mutableSetOf<T>()

    fun joined(network: T, ssid: String): Boolean {
        if (ssid != homeSsid) return false
        val first = homeNetworks.isEmpty()
        return homeNetworks.add(network) && first
    }

    fun left(network: T): Boolean = homeNetworks.remove(network) && homeNetworks.isEmpty()
}

internal enum class HomeHintResult { Accepted, Retry, Rejected }

internal fun homeHintResult(httpStatus: Int?): HomeHintResult = when (httpStatus) {
    202 -> HomeHintResult.Accepted
    null, 408, 429, in 500..599 -> HomeHintResult.Retry
    else -> HomeHintResult.Rejected
}

internal suspend fun retryHomeHint(
    wait: suspend (Long) -> Unit,
    canSend: () -> Boolean,
    send: suspend () -> HomeHintResult,
): HomeHintResult? {
    for (delay in listOf(0L, 1_000L, 2_000L, 4_000L)) {
        wait(delay)
        if (!canSend()) return null
        val result = send()
        if (result != HomeHintResult.Retry) return result
    }
    return HomeHintResult.Retry
}
