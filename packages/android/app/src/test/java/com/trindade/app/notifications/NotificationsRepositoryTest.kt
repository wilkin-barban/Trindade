package com.trindade.app.notifications

import com.trindade.app.network.NotificationItemDto
import com.trindade.app.network.NotificationListResponseDto
import com.trindade.app.network.NotificationPayloadDto
import com.trindade.app.network.NotificationReadAllResponseDto
import com.trindade.app.network.NotificationReadResponseDto
import com.trindade.app.network.NotificationsApi
import java.time.Instant
import java.time.ZonedDateTime
import kotlinx.coroutines.test.runTest
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Response

private class FakeStore : NotificationStore {
    var cursorValue = 0
    var cache: List<NotificationItemDto> = emptyList()
    var deferred: Set<Int> = emptySet()
    var reminded: Set<Int> = emptySet()
    var promptShown = false
    var updateVersion: String? = null
    override fun cursor() = cursorValue
    override fun saveCursor(value: Int) { if (value > cursorValue) cursorValue = value }
    override fun cachedItems() = cache
    override fun saveCachedItems(items: List<NotificationItemDto>) { cache = items }
    override fun deferredIds() = deferred
    override fun saveDeferredIds(ids: Set<Int>) { deferred = ids }
    override fun remindedIds() = reminded
    override fun saveRemindedIds(ids: Set<Int>) { reminded = ids }
    override fun permissionPromptShown() = promptShown
    override fun savePermissionPromptShown(shown: Boolean) { promptShown = shown }
    override fun lastUpdateNotifiedVersion() = updateVersion
    override fun saveLastUpdateNotifiedVersion(version: String) { updateVersion = version }
}

private class FakeSink : NotificationSink {
    val published = mutableListOf<Pair<Int, PublishDecision>>()
    val reminders = mutableListOf<Int>()
    val updates = mutableListOf<String>()
    override fun publish(item: NotificationItemDto, decision: PublishDecision) { published += item.id to decision }
    override fun publishUncertainReminder(item: NotificationItemDto) { reminders += item.id }
    override fun publishUpdateAvailable(version: String) { updates += version }
}

private class FakeApi(var pages: Map<Int, List<NotificationItemDto>>) : NotificationsApi {
    val afterCalls = mutableListOf<Int>()
    var unread = 0
    override suspend fun after(afterId: Int): Response<NotificationListResponseDto> {
        afterCalls += afterId
        return Response.success(NotificationListResponseDto(pages[afterId].orEmpty(), unread))
    }
    override suspend fun before(beforeId: Int?, limit: Int): Response<NotificationListResponseDto> =
        Response.success(NotificationListResponseDto(emptyList(), unread))
    override suspend fun markRead(id: Int): Response<NotificationReadResponseDto> =
        Response.error(404, "{}".toResponseBody())
    override suspend fun markAllRead(): Response<NotificationReadAllResponseDto> =
        Response.success(NotificationReadAllResponseDto(0, 0))
}

private fun item(id: Int, type: String = "dispatch_uncertain", createdAt: String = "2026-12-17T10:00:00Z") =
    NotificationItemDto(
        id = id, type = type, severity = "alert", title = "t$id", body = "b",
        createdAt = createdAt, payload = NotificationPayloadDto(attemptId = "att-$id"),
    )

class NotificationsRepositoryTest {

    private val noon = ZonedDateTime.of(2026, 12, 17, 12, 0, 0, 0, NotificationPolicy.PLANT_ZONE)
    private val night = ZonedDateTime.of(2026, 12, 17, 23, 30, 0, 0, NotificationPolicy.PLANT_ZONE)

    @Test
    fun pollAdvancesCursorPerPollAndDoesNotRepublish() = runTest {
        val store = FakeStore()
        val sink = FakeSink()
        val api = FakeApi(mapOf(0 to listOf(item(5)), 5 to emptyList()))
        val repo = NotificationsRepository(api, store, sink)

        val fresh = repo.poll(noon)
        assertEquals(listOf(5), fresh.map { it.id })
        assertEquals(5, store.cursor())
        assertEquals(listOf(5 to PublishDecision.PUBLISH_ALERT), sink.published)

        repo.poll(noon)
        assertEquals(listOf(0, 5), api.afterCalls)
        assertEquals(1, sink.published.size)
    }

    @Test
    fun pollDuringQuietHoursDefersAndFlushPublishesAfter() = runTest {
        val store = FakeStore()
        val sink = FakeSink()
        val api = FakeApi(mapOf(0 to listOf(item(7))))
        val repo = NotificationsRepository(api, store, sink)

        repo.poll(night)
        assertTrue(sink.published.isEmpty())
        assertEquals(setOf(7), store.deferredIds())

        repo.flushDeferred(noon)
        assertEquals(listOf(7 to PublishDecision.PUBLISH_ALERT), sink.published)
        assertTrue(store.deferredIds().isEmpty())
    }

    @Test
    fun uncertainReminderFiresOncePerItem() = runTest {
        val store = FakeStore()
        store.cache = listOf(item(9, createdAt = "2026-12-17T10:00:00Z"))
        val sink = FakeSink()
        val repo = NotificationsRepository(FakeApi(emptyMap()), store, sink)

        repo.publishDueReminders(Instant.parse("2026-12-17T13:00:00Z")) // 3 h: aún no
        assertTrue(sink.reminders.isEmpty())
        repo.publishDueReminders(Instant.parse("2026-12-17T14:30:00Z")) // ≥4 h: sí
        assertEquals(listOf(9), sink.reminders)
        repo.publishDueReminders(Instant.parse("2026-12-17T18:00:00Z")) // una sola vez
        assertEquals(listOf(9), sink.reminders)
        assertEquals(setOf(9), store.remindedIds())
    }

    @Test
    fun updateNotificationOnlyOncePerVersion() {
        val store = FakeStore()
        val sink = FakeSink()
        val repo = NotificationsRepository(FakeApi(emptyMap()), store, sink)
        repo.notifyUpdateAvailableOnce("0.9.0")
        repo.notifyUpdateAvailableOnce("0.9.0")
        repo.notifyUpdateAvailableOnce("0.9.1")
        assertEquals(listOf("0.9.0", "0.9.1"), sink.updates)
    }
}
