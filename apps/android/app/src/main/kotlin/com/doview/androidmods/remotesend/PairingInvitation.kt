package com.doview.androidmods.remotesend

import com.doview.androidmods.core.remotesend.Invite
import com.doview.androidmods.core.remotesend.canonicalId
import com.doview.androidmods.core.remotesend.remoteJson
import com.doview.androidmods.core.remotesend.unb64
import com.doview.androidmods.core.remotesend.ScopedInvitation
import com.doview.androidmods.core.remotesend.verify
import java.net.URI

private val invitationCode = Regex("[A-Za-z0-9_-]{1,8192}")
private val pairingQuery = Regex("code=([A-Za-z0-9_-]{1,8192})&transport=(tailnet|relay)")

internal fun readInvitation(code: String, relay: Boolean, now: Long = System.currentTimeMillis() / 1000, known: List<Device> = emptyList()): Device {
    val text = code.trim()
    require(invitationCode.matches(text)) { "Enter an invitation from Desktop Mods" }
    val decoded = unb64(text).decodeToString(throwOnInvalidSequence = true)
    val bundle = runCatching { remoteJson.decodeFromString<ScopedInvitation>(decoded) }.getOrNull()
    if (bundle != null) {
        val previous = known.find { it.pairId == bundle.device_id }
        val secret = if (previous == null) requireNotNull(bundle.key) { "Select an existing device to add this route." }
            else {
                require(bundle.key == null && bundle.allow.toSet() == previous.offered) { "This device is already paired." }
                previous.key
            }
        bundle.verify(secret, now)
        val routes = bundle.routes.map { item ->
            val origin = RemoteApi.endpoint(item.url)
            require(origin.toString() == item.url + "/" && origin.host.contains('.') &&
                origin.host != "relay.example.invalid") { "Choose a personal HTTPS route." }
            DeviceRoute(item.pair_id, origin.toString(), item.token, item.kind == "relay")
        }
        if (previous != null) {
            require(previous.additionalRoute == null && routes.size == 1 && routes.first().relay != previous.relay &&
                routes.first().pairId != previous.pairId) { "The existing route is unchanged." }
            return previous.copy(additionalRoute = routes.single())
        }
        val anchor = routes.single { it.pairId == bundle.device_id }
        val caps = bundle.allow.toSet()
        val action = when {
            "clipboard" in caps -> RemoteAction.COPY
            "file" in caps -> RemoteAction.SAVE
            else -> RemoteAction.PASTE
        }
        return Device(anchor.pairId, "", anchor.url, anchor.token, secret, anchor.relay,
            defaultAction = action, additionalRoute = routes.firstOrNull { it != anchor },
            offered = caps, approved = caps)
    }
    val invite = runCatching { remoteJson.decodeFromString<Invite>(decoded) }
        .getOrElse { throw IllegalArgumentException("The invitation is invalid") }
    require(invite.version == 1 && invite.expires_at > now) {
        "The invitation is incompatible or has expired. Get a new invitation from Desktop Mods."
    }
    require(unb64(invite.token).size == 32 && unb64(invite.key).size == 32) { "The invitation is invalid" }
    canonicalId(invite.pair_id)
    val endpoint = runCatching { RemoteApi.endpoint(invite.url).toString() }
        .getOrElse { throw IllegalArgumentException("The invitation must use an HTTPS receiver address") }
    return Device(invite.pair_id, "", endpoint, invite.token, invite.key, relay)
}

internal fun readPairingLink(link: String, known: List<Device> = emptyList()): Device {
    require(link.length <= 8_300) { "The pairing link is invalid" }
    val uri = runCatching { URI(link) }.getOrNull()
    require(uri?.scheme == "dovie-android-mods" && uri.rawAuthority == "remote-send" &&
        uri.rawPath == "/pair" && uri.rawFragment == null) { "The pairing link is invalid" }
    val query = pairingQuery.matchEntire(uri.rawQuery.orEmpty())
        ?: throw IllegalArgumentException("The pairing link is invalid")
    return readInvitation(query.groupValues[1], query.groupValues[2] == "relay", known = known)
}
