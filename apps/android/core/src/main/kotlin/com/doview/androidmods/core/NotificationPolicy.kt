package com.doview.androidmods.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.serialization.Serializable

@Serializable
enum class NoticeAction(val title: String) {
    ALLOW("Allow"), SILENCE("Silence"), HOLD("Hold for catch-up"), SNOOZE("Snooze"), DISMISS("Dismiss")
}

@Serializable
data class NoticeMatch(
    val app: String = "",
    val channel: String = "",
    val sender: String = "",
    val title: String = "",
    val text: String = "",
) {
    fun matches(item: NoticeInput) =
        (app.isEmpty() || item.app == app) && (channel.isEmpty() || channel == item.channel) &&
            item.sender.contains(sender, ignoreCase = true) && item.title.contains(title, ignoreCase = true) &&
            item.text.contains(text, ignoreCase = true)

    fun checkValid() {
        require(app.length <= 255 && channel.length <= 1000 && (channel.isEmpty() || app.isNotBlank()))
        require(listOf(sender, title, text).all { it.length <= 256 })
    }
}

data class NoticeInput(
    val app: String, val channel: String = "", val sender: String = "", val title: String = "",
    val text: String = "", val protected: Boolean = false,
)

@Serializable
data class QuietWindow(
    val days: Set<Int> = (1..7).toSet(), // ISO weekday of the start, including overnight windows
    val start: Int = 540,
    val end: Int = 1020,
) {
    fun checkValid() {
        require(days.isNotEmpty() && days.all { it in 1..7 } && start in 0..1439 && end in 0..1439 && start != end)
    }

    private fun interval(date: LocalDate, zone: ZoneId): Pair<Instant, Instant> {
        val from = date.atMinute(start, zone)
        val until = date.plusDays(if (end < start) 1 else 0).atMinute(end, zone)
        return from to until
    }

    fun active(at: ZonedDateTime): Boolean {
        val today = at.toLocalDate()
        val instant = at.toInstant()
        return listOf(today, today.minusDays(1)).any { day ->
            day.dayOfWeek.value in days && interval(day, at.zone).let { (a, b) -> instant >= a && instant < b }
        }
    }

    fun nextBoundary(at: ZonedDateTime): Long? {
        val now = at.toInstant()
        for (n in -1L..7L) {
            val day = at.toLocalDate().plusDays(n)
            if (day.dayOfWeek.value !in days) continue
            val (a, b) = interval(day, at.zone)
            if (a >= b) continue
            if (a > now) return a.toEpochMilli()
            if (b > now) return b.toEpochMilli()
        }
        return null
    }
}

fun LocalDate.atMinute(minute: Int, zone: ZoneId): Instant =
    atTime(minute / 60, minute % 60).atZone(zone).toInstant()

@Serializable
data class QuietSchedule(
    val id: String, val name: String, val window: QuietWindow,
    val enabled: Boolean = false,
    val onlyApps: Set<String> = emptySet(),
    val exceptions: Set<String> = emptySet(),
    val catchUp: Boolean = true,
) {
    fun applies(app: String) = app !in exceptions && (onlyApps.isEmpty() || app in onlyApps)
}

@Serializable
enum class RuleKind { VIP, TEMPORARY, CUSTOM, APP }

@Serializable
data class NoticeRule(
    val id: String, val name: String, val match: NoticeMatch, val action: NoticeAction,
    val created: Long, val kind: RuleKind = RuleKind.CUSTOM,
    val enabled: Boolean = true, val expires: Long = 0, val window: QuietWindow? = null,
    val snoozeMinutes: Int = 60, val cooldownMinutes: Int = 0,
) {
    fun inEffect(at: ZonedDateTime) = enabled && (expires == 0L || expires > at.toInstant().toEpochMilli()) &&
        window?.active(at) != false

    fun checkValid() {
        require(id.isNotBlank() && name.isNotBlank() && name.length <= 100)
        require(snoozeMinutes in 1..10080 && cooldownMinutes in 0..10080 && expires >= 0)
        require(kind != RuleKind.VIP || (action == NoticeAction.ALLOW && match != NoticeMatch()))
        require(kind != RuleKind.APP || match.app.isNotBlank())
        match.checkValid()
        window?.checkValid()
    }
}

@Serializable
data class NotificationSettings(
    val enabled: Boolean = false,
    val rules: List<NoticeRule> = emptyList(),
    val schedules: List<QuietSchedule> = listOf(
        QuietSchedule("work", "Work", QuietWindow((1..5).toSet(), 540, 1020)),
        QuietSchedule("evening", "Evening", QuietWindow(start = 1080, end = 1320)),
        QuietSchedule("sleep", "Sleep", QuietWindow(start = 1320, end = 420)),
        QuietSchedule("focus", "Focus", QuietWindow((1..5).toSet(), 600, 660)),
    ),
    val dailyMinute: Int? = null,
    val duplicateSeconds: Int = 30,
) {
    fun checkValid() {
        require(rules.size <= 512 && rules.distinctBy { it.id }.size == rules.size)
        require(schedules.size <= 64 && schedules.distinctBy { it.id }.size == schedules.size)
        require(dailyMinute == null || dailyMinute in 0..1439)
        require(duplicateSeconds in 0..3600)
        rules.forEach { it.checkValid() }
        schedules.forEach { schedule ->
            require(schedule.name.isNotBlank() && schedule.name.length <= 80 && schedule.id.isNotBlank())
            schedule.window.checkValid()
        }
    }
}

data class NoticeDecision(
    val action: NoticeAction = NoticeAction.ALLOW, val reason: String = "No matching rule",
    val ruleId: String? = null, val snoozeMinutes: Int = 0,
)

/** Compile once per configuration. App-scoped rules are merged with global rules in user order. */
class NotificationPolicy(val settings: NotificationSettings) {
    private val byApp = settings.rules.withIndex().groupBy { it.value.match.app }
    private val global = byApp[""].orEmpty()
    private val priority = compareBy<IndexedValue<NoticeRule>> { it.value.kind.ordinal }
        .thenByDescending { if (it.value.kind == RuleKind.APP && it.value.match.channel.isNotEmpty()) 1 else 0 }
        .thenBy { it.index }

    fun decide(
        item: NoticeInput, at: ZonedDateTime, focusUntil: Long = 0, paused: Boolean = false,
        previousAt: Long? = null,
    ): NoticeDecision {
        if (item.protected) return NoticeDecision(reason = "Protected by Android Mods")
        if (!settings.enabled || paused) return NoticeDecision(reason = "Filtering paused")
        val match = (global + byApp[item.app].orEmpty()).asSequence()
            .filter { (_, rule) -> rule.match.matches(item) && rule.inEffect(at) }.minWithOrNull(priority)?.value
        if (match == null || match.kind == RuleKind.APP) {
            if (focusUntil > at.toInstant().toEpochMilli()) return NoticeDecision(NoticeAction.HOLD, "Focus session")
            val schedules = settings.schedules.filter { it.enabled && it.applies(item.app) && it.window.active(at) }
            if (schedules.isNotEmpty()) return NoticeDecision(
                if (schedules.any { it.catchUp }) NoticeAction.HOLD else NoticeAction.SILENCE,
                schedules.joinToString { it.name },
            )
        }
        if (match == null) return NoticeDecision()
        if (match.cooldownMinutes > 0 &&
            (previousAt == null || at.toInstant().toEpochMilli() - previousAt !in 0 until match.cooldownMinutes * 60_000L))
            return NoticeDecision(reason = "First in cooldown · " + match.name, ruleId = match.id)
        return NoticeDecision(match.action, match.name, match.id, match.snoozeMinutes)
    }
}
