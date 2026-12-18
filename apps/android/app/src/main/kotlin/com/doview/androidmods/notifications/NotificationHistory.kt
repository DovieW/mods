package com.doview.androidmods.notifications

import android.content.Context
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.PagingSource
import androidx.room.*
import androidx.sqlite.db.SimpleSQLiteQuery
import androidx.sqlite.db.SupportSQLiteQuery
import com.doview.androidmods.core.NoticeInput
import kotlinx.coroutines.flow.Flow

// Only plain text and opaque notification identifiers live here. Never serialize a PendingIntent.
@Entity(indices = [
    Index("posted"), Index("app", "posted"), Index("systemKey", "posted"), Index("rule", "posted"),
    Index("digest", "app", "posted"), Index("digest", "timed"),
])
internal data class SavedNotice(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val systemKey: String,
    val posted: Long,
    val app: String,
    val appName: String,
    val channel: String,
    val channelName: String,
    val sender: String,
    val title: String,
    val text: String,
    val action: String,
    val reason: String,
    val rule: String?,
    val outcome: String,
    val timed: Boolean = false,
    val digest: Long = 0,
    val removed: Long = 0,
    val snoozedUntil: Long = 0,
    val repeats: Int = 1,
    val localOnly: Boolean = false,
) {
    fun input() = NoticeInput(app, channel, sender, title, text)
}

@Fts4(contentEntity = SavedNotice::class, tokenizer = "unicode61")
@Entity
internal data class NoticeSearch(
    val appName: String, val app: String, val channelName: String,
    val sender: String, val title: String, val text: String,
)

@Entity(indices = [Index("created"), Index("remindAt")])
internal data class CatchUp(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val created: Long,
    val title: String,
    val count: Int = 0,
    val summary: String = "",
    val status: String = "",
    val reviewed: Boolean = false,
    val remindAt: Long = 0,
    val revision: Long = 0,
)

internal data class NoticeVolume(
    val app: String, val appName: String, val total: Int, val recent: Int, val quieted: Int, val latest: Long,
)

internal data class ObservedChannel(val channel: String, val channelName: String)
internal data class DigestApp(val app: String, val appName: String, val total: Int)
internal data class TimedGroup(val app: String, val rule: String?)
internal data class DigestLine(
    val app: String, val appName: String, val sender: String, val title: String, val text: String, val id: Long = 0,
)

@Dao
internal interface NoticeDao {
    @Insert suspend fun add(row: SavedNotice): Long
    @Update suspend fun update(row: SavedNotice)
    @Query("SELECT * FROM SavedNotice WHERE systemKey=:key ORDER BY posted DESC,id DESC LIMIT 1")
    suspend fun latest(key: String): SavedNotice?
    @Query("SELECT posted FROM SavedNotice WHERE rule=:rule AND action='ALLOW' ORDER BY posted DESC LIMIT 1")
    suspend fun lastAllowed(rule: String): Long?
    @Query("UPDATE SavedNotice SET outcome=:outcome, snoozedUntil=:until WHERE id=:id")
    suspend fun outcome(id: Long, outcome: String, until: Long = 0)
    @Query("UPDATE SavedNotice SET removed=:now WHERE systemKey=:key AND posted<=:posted AND removed=0")
    suspend fun removed(key: String, posted: Long, now: Long)
    @Query("SELECT * FROM SavedNotice WHERE id=:id")
    fun observe(id: Long): Flow<SavedNotice?>
    @Query("SELECT * FROM SavedNotice ORDER BY posted DESC,id DESC LIMIT :limit")
    suspend fun examples(limit: Int = 300): List<SavedNotice>

    @RawQuery(observedEntities = [SavedNotice::class])
    fun page(query: SupportSQLiteQuery): PagingSource<Int, SavedNotice>
    @Query("""SELECT app, appName, COUNT(*) AS total, SUM(posted>=:since) AS recent,
        SUM(action!='ALLOW') AS quieted, MAX(posted) AS latest FROM SavedNotice
        GROUP BY app ORDER BY recent DESC, latest DESC""")
    fun volumes(since: Long): Flow<List<NoticeVolume>>
    @Query("SELECT DISTINCT channel,channelName FROM SavedNotice WHERE app=:app AND channel!='' ORDER BY channelName")
    fun channels(app: String): Flow<List<ObservedChannel>>
    @Query("SELECT COUNT(*) FROM SavedNotice WHERE digest=0 AND action!='DISMISS'")
    fun pending(): Flow<Int>
    @Query("SELECT DISTINCT app,rule FROM SavedNotice WHERE digest=0 AND timed=1")
    suspend fun waitingApps(): List<TimedGroup>

    @Insert suspend fun create(digest: CatchUp): Long
    @Query("""UPDATE SavedNotice SET digest=:id WHERE digest=0 AND action!='DISMISS' AND posted<=:through
        AND (:includeHeld OR timed=0)""")
    suspend fun assign(id: Long, through: Long, includeHeld: Boolean): Int
    @Query("UPDATE SavedNotice SET digest=:id WHERE digest=0 AND timed=1 AND app IN (:apps) AND rule IS :rule")
    suspend fun release(id: Long, apps: List<String>, rule: String?): Int
    @Query("UPDATE CatchUp SET count=:count WHERE id=:id")
    suspend fun setCount(id: Long, count: Int)
    @Query("SELECT * FROM CatchUp WHERE id=:id")
    suspend fun getDigest(id: Long): CatchUp?
    @Query("SELECT * FROM CatchUp WHERE id=:id")
    fun digest(id: Long): Flow<CatchUp?>
    @Query("SELECT * FROM CatchUp ORDER BY created DESC,id DESC")
    fun digests(): PagingSource<Int, CatchUp>
    @Query("SELECT * FROM CatchUp ORDER BY created DESC,id DESC LIMIT 1")
    fun latestDigest(): Flow<CatchUp?>
    @Query("SELECT app,appName,COUNT(*) AS total FROM SavedNotice WHERE digest=:id GROUP BY app ORDER BY appName COLLATE NOCASE")
    fun groups(id: Long): Flow<List<DigestApp>>
    @Query("""SELECT app,appName,sender,title,text,id FROM SavedNotice WHERE id IN
        (SELECT MAX(id) FROM SavedNotice WHERE digest=:id AND localOnly=0 GROUP BY app)
        ORDER BY posted DESC,id DESC LIMIT 120""")
    suspend fun representatives(id: Long): List<DigestLine>
    @Query("""SELECT app,appName,sender,title,text,id FROM SavedNotice WHERE digest=:id AND localOnly=0
        ORDER BY posted DESC,id DESC LIMIT :limit OFFSET :offset""")
    suspend fun lines(id: Long, offset: Int, limit: Int): List<DigestLine>
    @Query("""UPDATE CatchUp SET summary=:summary,status=:status WHERE id=:id AND revision=:revision""")
    suspend fun summarize(id: Long, revision: Long, summary: String, status: String): Int
    @Query("UPDATE CatchUp SET reviewed=:reviewed,remindAt=:remindAt WHERE id=:id")
    suspend fun review(id: Long, reviewed: Boolean, remindAt: Long = 0)
    @Query("SELECT * FROM CatchUp WHERE remindAt>0 AND remindAt<=:now")
    suspend fun due(now: Long): List<CatchUp>
    @Query("SELECT MIN(remindAt) FROM CatchUp WHERE remindAt>0")
    suspend fun nextReminder(): Long?

    @Query("DELETE FROM SavedNotice WHERE id IN (:ids)") suspend fun delete(ids: List<Long>)
    @Query("DELETE FROM SavedNotice WHERE app=:app") suspend fun deleteApp(app: String)
    @Query("DELETE FROM SavedNotice WHERE posted<:cutoff") suspend fun expire(cutoff: Long)
    @Query("DELETE FROM SavedNotice WHERE digest=:id") suspend fun deleteOriginals(id: Long)
    @Query("DELETE FROM CatchUp WHERE id=:id") suspend fun deleteDigest(id: Long)
    @Query("DELETE FROM SavedNotice") suspend fun clearHistory()
    @Query("""UPDATE CatchUp SET summary='',status='Originals changed',revision=revision+1,
        count=(SELECT COUNT(*) FROM SavedNotice WHERE digest=CatchUp.id)
        WHERE count!=(SELECT COUNT(*) FROM SavedNotice WHERE digest=CatchUp.id)""")
    suspend fun invalidateChanged()
    @Query("SELECT id FROM CatchUp WHERE count!=(SELECT COUNT(*) FROM SavedNotice WHERE digest=CatchUp.id)")
    suspend fun changed(): List<Long>
    @Query("DELETE FROM CatchUp WHERE count=0") suspend fun removeEmpty()
}

internal enum class GroupBy(val label: String) { DATE("Date"), APP("App"), CONVERSATION("Conversation") }

internal data class NoticeFilter(
    val search: String = "", val action: String = "", val removed: Boolean = false,
    val app: String = "", val group: GroupBy = GroupBy.DATE, val digest: Long? = null,
) {
    fun query(): SupportSQLiteQuery {
        val predicates = mutableListOf<String>()
        val args = mutableListOf<Any>()
        val words = Regex("[\\p{L}\\p{N}]+").findAll(search.take(200)).take(12)
            .joinToString(" ") { "\"" + it.value + "*\"" }
        if (words.isNotEmpty()) {
            predicates += "id IN (SELECT rowid FROM NoticeSearch WHERE NoticeSearch MATCH ?)"
            args += words
        }
        if (app.isNotEmpty()) { predicates += "app=?"; args += app }
        if (action.isNotEmpty()) { predicates += "action=?"; args += action }
        if (removed) predicates += "removed>0"
        if (digest != null) { predicates += "digest=?"; args += digest }
        val where = if (predicates.isEmpty()) "" else " WHERE " + predicates.joinToString(" AND ")
        val order = when (group) {
            GroupBy.DATE -> ""
            GroupBy.APP -> "appName COLLATE NOCASE,app,"
            GroupBy.CONVERSATION -> "appName COLLATE NOCASE,app,COALESCE(NULLIF(sender,''),title) COLLATE NOCASE,"
        }
        return SimpleSQLiteQuery("SELECT * FROM SavedNotice" + where + " ORDER BY " + order +
            "posted DESC,id DESC", args.toTypedArray())
    }
}

@Database(entities = [SavedNotice::class, NoticeSearch::class, CatchUp::class], version = 1)
internal abstract class NotificationHistory : RoomDatabase() {
    abstract fun notices(): NoticeDao
    fun page(filter: NoticeFilter) = Pager(PagingConfig(40, enablePlaceholders = false)) {
        notices().page(filter.query())
    }.flow
    fun digests() = Pager(PagingConfig(20, enablePlaceholders = false)) { notices().digests() }.flow

    // Freeze membership before starting any provider work. Concurrent alarms cannot claim the same item.
    // A daily recap respects active holds. Only an explicit "Catch up now" releases everything.
    suspend fun collect(
        now: Long, title: String, ready: List<TimedGroup>? = null, dailyThrough: Long? = null,
    ): CatchUp? =
        withTransaction {
            val manual = ready == null && dailyThrough == null
            if (!manual && ready.isNullOrEmpty() && dailyThrough == null) return@withTransaction null
            val dao = notices()
            val id = dao.create(CatchUp(created = now, title = title))
            val ordinary = if (dailyThrough != null || manual) dao.assign(id, dailyThrough ?: now, manual) else 0
            val size = ordinary + ready.orEmpty().groupBy({ it.rule }, { it.app }).entries.sumOf { (rule, apps) ->
                apps.chunked(500).sumOf { dao.release(id, it, rule) }
            }
            if (size == 0) { dao.deleteDigest(id); null }
            else { dao.setCount(id, size); dao.getDigest(id) }
        }

    suspend fun remove(block: suspend NoticeDao.() -> Unit): List<Long> = withTransaction {
        val dao = notices()
        dao.block()
        val changed = dao.changed()
        if (changed.isNotEmpty()) {
            dao.invalidateChanged()
            dao.removeEmpty()
        }
        changed
    }

    companion object {
        fun open(context: Context) = Room.databaseBuilder(context, NotificationHistory::class.java,
            "notification-history.db").build()
    }
}
