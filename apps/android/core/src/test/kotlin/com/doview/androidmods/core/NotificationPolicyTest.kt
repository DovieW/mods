package com.doview.androidmods.core

import java.time.ZonedDateTime
import kotlin.test.*

class NotificationPolicyTest {
    private val now = ZonedDateTime.parse("2026-12-18T23:00:00-05:00[America/New_York]")
    private val clock = now.toInstant().toEpochMilli()
    private val night = QuietWindow(setOf(5), 22 * 60, 7 * 60)
    private val work = QuietSchedule("s", "Night", night, true)
    private val settings = NotificationSettings(enabled = true, schedules = listOf(work))
    private val item = NoticeInput("chat", "friends", "Jane", "Plans", "Tonight")
    private val base = NoticeRule("one", "Messages", NoticeMatch(app = "chat"), NoticeAction.DISMISS, clock)

    @Test fun overnightUsesStartDayAndExclusiveEnd() {
        assertTrue(night.active(now.plusHours(7)))
        assertFalse(night.active(now.plusHours(8)))
        assertFalse(night.active(now.minusHours(2)))
        assertFalse(night.active(now.plusDays(1)))
        assertEquals(clock + 8 * 3600000, night.nextBoundary(now))
        assertEquals(clock - 3600000, night.nextBoundary(now.minusHours(2)))
    }

    @Test fun clockChangesUseCivilTime() {
        val spring = ZonedDateTime.parse("2026-03-08T01:00:00-05:00[America/New_York]")
        val fall = ZonedDateTime.parse("2026-11-01T01:00:00-04:00[America/New_York]")
        val hours = QuietWindow(start = 0, end = 240)
        assertEquals(spring.plusHours(2).toInstant().toEpochMilli(), hours.nextBoundary(spring))
        assertEquals(fall.plusHours(4).toInstant().toEpochMilli(), hours.nextBoundary(fall))
    }

    @Test fun protectVipExpiryAndSchedules() {
        val vip = base.copy(id = "vip", kind = RuleKind.VIP, match = NoticeMatch(sender = "JANE"), action = NoticeAction.ALLOW)
        val timed = base.copy(id = "timed", kind = RuleKind.TEMPORARY, action = NoticeAction.SNOOZE, expires = clock + 10)
        val app = base.copy(id = "app", kind = RuleKind.APP)
        fun policy(vararg rules: NoticeRule) = NotificationPolicy(settings.copy(rules = rules.toList()))
        assertEquals("vip", policy(base, timed, vip).decide(item, now).ruleId)
        assertEquals("timed", policy(base, timed).decide(item, now).ruleId)
        assertEquals("one", policy(base, timed).decide(item, now.plusSeconds(1)).ruleId)
        assertEquals(NoticeAction.HOLD, policy(app).decide(item, now).action)
        assertEquals(NoticeAction.DISMISS, policy(app).decide(item, now.plusHours(10)).action)
        assertEquals(NoticeAction.ALLOW, policy(base).decide(item.copy(protected = true), now).action)
        assertEquals(NoticeAction.ALLOW, policy(base).decide(item, now, paused = true).action)
        assertEquals(NoticeAction.ALLOW, NotificationPolicy(settings.copy(enabled = false)).decide(item, now).action)
    }

    @Test fun exceptionsOverlapAndCooldown() {
        val excluded = work.copy(exceptions = setOf("chat"))
        val extra = work.copy(id = "two", catchUp = false)
        fun action(vararg schedules: QuietSchedule) = NotificationPolicy(settings.copy(schedules = schedules.toList())).decide(item, now).action
        assertEquals(NoticeAction.ALLOW, action(excluded))
        assertEquals(NoticeAction.SILENCE, action(extra, excluded))
        assertEquals(NoticeAction.HOLD, action(extra, work))
        val rule = base.copy(match = NoticeMatch("chat", "friends", "jan", "PLANS", "Night"), cooldownMinutes = 1)
        val policy = NotificationPolicy(settings.copy(rules = listOf(rule)))
        assertEquals(NoticeAction.ALLOW, policy.decide(item, now).action)
        assertEquals(NoticeAction.DISMISS, policy.decide(item, now, previousAt = clock - 50).action)
        assertEquals(NoticeAction.ALLOW, policy.decide(item, now, previousAt = clock - 60000).action)
        assertEquals(NoticeAction.HOLD, policy.decide(item.copy(channel = "other"), now).action)
    }

    @Test fun catalogAndPortableSettings() {
        val old = ModsConfig.decode("""{"smartDndEnabled":true}""")
        assertFalse(old.notifications.enabled)
        assertTrue(old.smartDndEnabled)
        val saved = old.copy(notifications = settings.copy(rules = listOf(base)))
        assertEquals(saved, ModsConfig.decode(ModsConfig.json.encodeToString(ModsConfig.serializer(), saved)))
        assertTrue(ModId.NOTIFICATION_MANAGER in findMods(saved, "catch up", ModFilter.ENABLED))
        assertFailsWith<IllegalArgumentException> { settings.copy(rules = listOf(base, base)).checkValid() }
        assertFailsWith<IllegalArgumentException> { QuietWindow(start = 90, end = 90).checkValid() }
    }
}
