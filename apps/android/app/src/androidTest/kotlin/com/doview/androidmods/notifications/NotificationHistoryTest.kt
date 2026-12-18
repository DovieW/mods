package com.doview.androidmods.notifications

import android.app.Notification
import android.os.Process
import android.service.notification.StatusBarNotification
import androidx.paging.PagingSource
import androidx.room.Room
import androidx.room.withTransaction
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.doview.androidmods.core.*
import java.time.ZonedDateTime
import java.util.UUID
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NotificationHistoryTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val settings = NotificationSettings(enabled = true)
    private val now = System.currentTimeMillis()
    private val at = ZonedDateTime.now()
    private fun item(app: String = "mail", key: String = "first", text: String = "Planning tomorrow", offset: Long = 0) =
        PostedNotice(key, now + offset, NoticeInput(app, "updates", "Sam", "Project", text), "Updates")
    private suspend fun page(source: PagingSource<Int, SavedNotice>): List<SavedNotice> {
        val loaded = source.load(PagingSource.LoadParams.Refresh(null, 25, false))
        return (loaded as PagingSource.LoadResult.Page).data
    }

    @Suppress("DEPRECATION")
    @Test fun protectedAndSensitiveEntriesStayOutsideHistory() {
        fun sample(title: String, category: String, ongoing: Boolean = false, secret: Boolean = false): StatusBarNotification {
            val n = Notification.Builder(context, "updates").setContentTitle(title).setContentText("Meeting at noon")
                .setCategory(category).setOngoing(ongoing)
                .setVisibility(if (secret) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PRIVATE).build()
            return StatusBarNotification("mail", "mail", 7, null, Process.myUid(), Process.myPid(),
                0, n, Process.myUserHandle(), now)
        }
        assertEquals("Meeting at noon", sample("Team", "msg").snapshot(context.packageName, "Mail")!!.input.text)
        assertNull(sample("Team", "msg").snapshot("mail", "Mail"))
        assertNull(sample("Team", "msg", secret = true).snapshot(context.packageName, "Mail"))
        assertNull(sample("Team", "msg", ongoing = true).snapshot(context.packageName, "Mail"))
        assertNull(sample("Your login code", "msg").snapshot(context.packageName, "Mail"))
        for (category in listOf("alarm", "call", "transport", "navigation", "service", "sys", "progress")) {
            assertNull(sample("Example", category).snapshot(context.packageName, "Mail"))
        }
    }

    @Test fun duplicatesCooldownSnoozeAndPrivacy() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, NotificationHistory::class.java).build()
        try {
            val dao = db.notices()
            val policy = NotificationPolicy(settings)
            val privacy = LocalNotices(noAi = setOf("mail"), excluded = setOf("private"))
            assertNull(dao.record(item(app = "private"), "Private", policy, privacy, at))
            assertNull(dao.record(item(), "Mail", NotificationPolicy(NotificationSettings()), privacy, at))
            val first = dao.record(item(), "Mail", policy, privacy, at)!!
            assertNull(dao.record(item(), "Mail", policy, privacy, at))
            val grouped = dao.record(item(offset = 12), "Mail", policy, privacy, at)!!
            assertEquals(first.id, grouped.id)
            assertEquals(2, grouped.repeats)
            assertTrue(grouped.localOnly)
            dao.removed("first", now, now)
            assertEquals(0L, dao.latest("first")!!.removed)
            dao.removed("first", now + 12, now + 15)
            assertTrue(dao.latest("first")!!.removed > 0)
            val snooze = NoticeRule("r", "Wait", NoticeMatch("mail"), NoticeAction.SNOOZE, now, cooldownMinutes = 1)
            val quiet = NotificationPolicy(settings.copy(rules = listOf(snooze)))
            assertEquals("ALLOW", dao.record(item(offset = 100), "Mail", quiet, privacy, localTime(now + 100))!!.action)
            val muted = dao.record(item(offset = 200), "Mail", quiet, privacy, localTime(now + 200))!!
            assertEquals("SNOOZE", muted.action)
            dao.outcome(muted.id, "Snooze requested", now + 5500)
            val back = dao.record(item(offset = 5500), "Mail", quiet, privacy, localTime(now + 5500))!!
            assertEquals("ALLOW", back.action)
            assertEquals("Returned after snooze", back.reason)
            assertTrue(dao.lines(0, 0, 100).isEmpty())
        } finally { db.close() }
    }

    @Test fun indexedSearchBatchMembershipRemovalAndPersistence() = runBlocking {
        val filename = "notification-test-" + UUID.randomUUID()
        var db = Room.databaseBuilder(context, NotificationHistory::class.java, filename).build()
        try {
            val dao = db.notices()
            val policy = NotificationPolicy(settings)
            val privacy = LocalNotices(focusUntil = now + 60_000)
            val a = dao.record(item(), "Mail", policy, privacy, at)!!
            dao.record(item("chat", "second", "Meet דוב"), "Chat", policy, privacy, at)
            dao.record(item("chat", "third", "Later"), "Chat", policy, LocalNotices(), at)
            assertEquals(3, dao.pending().first())
            assertEquals(listOf(a.id), page(dao.page(NoticeFilter("Plan tom").query())).map { it.id })
            assertEquals(1, page(dao.page(NoticeFilter("דוב \"*").query())).size)
            assertEquals(2, page(dao.page(NoticeFilter(action = "HOLD").query())).size)
            val ids = coroutineScope { List(2) { async { db.collect(now + 1, "Quiet", dao.waitingApps()) } }.awaitAll() }.filterNotNull()
            assertEquals(1, ids.size)
            val batch = ids.first()
            assertEquals(2, batch.count)
            val input = summaryInput(setOf("chat"), dao.representatives(batch.id)) { offset, size ->
                dao.lines(batch.id, offset, size)
            }
            assertEquals(1, input.messages.size)
            assertTrue("Planning tomorrow" in input.messages.toString())
            assertEquals(2, dao.groups(batch.id).first().size)
            assertEquals(1, dao.pending().first())
            assertEquals(1, dao.summarize(batch.id, 0, "Fixture summary", "Ready"))
            dao.review(batch.id, false, now + 60)
            assertEquals(now + 60, dao.nextReminder())
            db.close()
            db = Room.databaseBuilder(context, NotificationHistory::class.java, filename).build()
            val restored = db.notices()
            assertEquals("Fixture summary", restored.getDigest(batch.id)!!.summary)
            assertEquals(listOf(batch.id), db.remove { deleteApp("mail") })
            assertEquals("", restored.getDigest(batch.id)!!.summary)
            assertEquals(0, restored.summarize(batch.id, 0, "Late summary", "Ready"))
            assertTrue(page(restored.page(NoticeFilter("Planning").query())).isEmpty())
            db.remove { expire(now + 1) }
            assertNull(restored.getDigest(batch.id))
            assertTrue(restored.examples().isEmpty())
        } finally {
            db.close()
            context.deleteDatabase(filename)
        }
    }

    @Test fun dailyCatchUpRespectsHoldsAndCombinesCoincidentBoundaries() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, NotificationHistory::class.java).build()
        try {
            val dao = db.notices()
            val policy = NotificationPolicy(settings)
            val focus = LocalNotices(focusUntil = now + 60_000)
            dao.record(item(), "Mail", policy, focus, at)
            dao.record(item("chat", "second"), "Chat", policy, LocalNotices(), at)
            dao.record(item("chat", "later", offset = 50), "Chat", policy, LocalNotices(), at)
            val first = db.collect(now + 100, "Daily", emptyList(), dailyThrough = now)!!
            assertEquals("chat", dao.groups(first.id).first().single().app)
            assertEquals(1, first.count)
            assertEquals(2, dao.pending().first())
            val ready = dao.waitingApps()
            val combined = db.collect(now + 60_000, "Daily", ready, dailyThrough = now + 60_000)!!
            assertEquals(2, combined.count)
            assertEquals(2, dao.groups(combined.id).first().size)
            assertNull(db.collect(now + 60_001, "Quiet", ready))
            dao.record(item("chat", "manual"), "Chat", policy, focus, at)
            assertEquals(1, db.collect(now + 5, "Manual")!!.count)
        } finally { db.close() }
    }

    @Test fun explicitDismissStaysInHistoryAndOutOfCatchUps() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, NotificationHistory::class.java).build()
        try {
            val dao = db.notices()
            val discard = NoticeRule("noise", "Ignore", NoticeMatch("mail"), NoticeAction.DISMISS, now)
            val policy = NotificationPolicy(settings.copy(rules = listOf(discard)))
            dao.record(item(), "Mail", policy, LocalNotices(), at)
            assertEquals(0, dao.pending().first())
            assertNull(db.collect(now + 5, "Daily"))
            assertEquals("DISMISS", dao.examples().single().action)
        } finally { db.close() }
    }

    @Test fun boundedPagesWithTenThousandNotifications() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, NotificationHistory::class.java).build()
        try {
            val dao = db.notices()
            val row = dao.record(item(), "Mail", NotificationPolicy(settings), LocalNotices(), at)!!
            val insert = measureTimeMillis {
                db.withTransaction {
                    repeat(9999) { index ->
                        dao.add(row.copy(id = 0, posted = now + index + 1, systemKey = "key-$index",
                            app = "app" + index % 20, text = if (index % 100 == 0) "Distinct phrase" else "Routine"))
                    }
                }
            }
            val search = measureTimeMillis {
                val results = page(dao.page(NoticeFilter("Dist phr").query()))
                assertEquals(25, results.size)
                assertTrue(results.all { it.text == "Distinct phrase" })
            }
            assertEquals(10000, dao.pending().first())
            val claim = measureTimeMillis {
                assertEquals(10000, db.collect(now + 10000, "Daily")!!.count)
            }
            android.util.Log.i("NoticeFixture", "10000 rows · seed $insert ms · search $search ms · collect $claim ms")
            Unit
        } finally { db.close() }
    }
}
