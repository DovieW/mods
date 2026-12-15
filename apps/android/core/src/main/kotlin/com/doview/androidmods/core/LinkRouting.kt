package com.doview.androidmods.core

import java.net.URI
import kotlinx.serialization.Serializable

private val packageId = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")
private val dnsLabel = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")

data class WebLink(val host: String, val path: String) {
    companion object {
        fun parse(value: String): WebLink? {
            if (value.length !in 1..32768 || value.any { it.isISOControl() || it == '\\' }) return null
            val uri = runCatching { URI(value) }.getOrNull() ?: return null
            if (uri.scheme?.lowercase() !in setOf("http", "https") || uri.rawUserInfo != null ||
                uri.port > 65535 || uri.port == 0) return null
            val host = uri.host?.lowercase()?.removeSuffix(".") ?: return null
            if (host.isEmpty()) return null
            return WebLink(host, uri.normalize().rawPath.ifEmpty { "/" })
        }
    }
}

@Serializable
data class SiteRule(
    val host: String,
    val destination: String,
    val path: String = "/",
    val subdomains: Boolean = false,
) {
    fun valid(): Boolean = host.length in 1..253 && host.split('.').all { dnsLabel.matches(it) } &&
        (!subdomains || '.' in host) && path.length in 1..512 && path.startsWith("/") &&
        '?' !in path && '#' !in path && WebLink.parse("https://$host$path") == WebLink(host, path) &&
        (destination == ASK || packageId.matches(destination))

    fun matches(link: WebLink): Boolean =
        (link.host == host || (subdomains && link.host.endsWith(".$host"))) &&
            (path == "/" || link.path == path || link.path.startsWith(path.trimEnd('/') + "/"))

    companion object { const val ASK = "ask" }
}

@Serializable
data class LinkRouting(
    val enabled: Boolean = false,
    val fallback: String = "com.android.chrome",
    val rules: List<SiteRule> = emptyList(),
) {
    fun check() {
        require(fallback == SiteRule.ASK || packageId.matches(fallback))
        require(rules.size <= 100 && rules.all { it.valid() })
        require(rules.distinctBy { Triple(it.host, it.path, it.subdomains) }.size == rules.size)
    }

    fun match(link: WebLink): SiteRule? = rules.filter { it.matches(link) }.maxWithOrNull(
        compareBy<SiteRule>({ it.host.length }, { it.path.length }, { !it.subdomains }),
    )
}
