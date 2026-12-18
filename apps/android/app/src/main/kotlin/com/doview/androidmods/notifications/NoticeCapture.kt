package com.doview.androidmods.notifications

import com.doview.androidmods.core.*
import java.time.ZonedDateTime

internal suspend fun NoticeDao.record(
    post: PostedNotice,
    appName: String,
    policy: NotificationPolicy,
    local: LocalNotices,
    at: ZonedDateTime,
): SavedNotice? {
    val now = at.toInstant().toEpochMilli()
    val input = post.input
    if (input.app in local.excluded || input.protected || !policy.settings.enabled) return null
    val last = latest(post.key)
    val same = last?.input() == input
    if (last != null && last.posted > post.at) return null
    if (same && last.posted == post.at) return null
    // Android re-posts a snoozed alert with the same key. Let the user see it when it returns.
    val back = last != null && same && last.snoozedUntil > 0
    val paused = local.pauseUntil > now
    var decision = if (back) NoticeDecision(reason = "Returned after snooze")
        else policy.decide(input, at, local.focusUntil, paused)
    val rule = decision.ruleId?.let { id -> policy.settings.rules.find { it.id == id } }
    if (rule != null && rule.cooldownMinutes > 0)
        decision = policy.decide(input, at, local.focusUntil, paused, lastAllowed(rule.id))
    val timed = decision.action == NoticeAction.HOLD &&
        (rule == null || rule.window != null || rule.expires > 0)
    val item = SavedNotice(
        systemKey = post.key, posted = post.at, app = input.app, appName = appName,
        channel = input.channel, channelName = post.channelName, sender = input.sender, title = input.title,
        text = input.text, action = decision.action.name, reason = decision.reason, rule = decision.ruleId,
        timed = timed, localOnly = input.app in local.noAi, outcome =
            if (decision.action == NoticeAction.ALLOW) "Left in Android" else "Saved before filtering",
    )
    if (last != null && same && !back && last.digest == 0L &&
        post.at - last.posted in 1..policy.settings.duplicateSeconds * 1000L &&
        last.action == item.action && last.reason == item.reason && last.localOnly == item.localOnly) {
        val grouped = item.copy(id = last.id, repeats = last.repeats + 1)
        update(grouped)
        return grouped
    }
    return item.copy(id = add(item))
}

internal fun NotificationSettings.ready(
    pending: List<TimedGroup>, at: ZonedDateTime, focusUntil: Long,
): List<TimedGroup> {
    val now = at.toInstant().toEpochMilli()
    if (focusUntil > now) return emptyList()
    val active = schedules.filter { it.enabled && it.window.active(at) }
    val holding = rules.filter { it.action == NoticeAction.HOLD && it.inEffect(at) }.map { it.id }.toSet()
    return pending.filter { item -> item.rule !in holding && active.none { it.applies(item.app) } }
}
