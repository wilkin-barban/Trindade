package com.trindade.app.notifications

import com.trindade.app.network.NotificationItemDto
import com.trindade.app.network.NotificationsApi
import com.trindade.app.network.runCatchingCancellable
import java.time.Instant
import java.time.ZonedDateTime
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * El buzón en el teléfono: sondeo por cursor, centro paginado, leídos y contador.
 *
 * El servidor es la verdad del buzón; el [NotificationStore] guarda solo el cursor
 * por usuario, la caché local (para diferidos y recordatorios) y la memoria de lo
 * ya publicado en este teléfono. Un fallo de red no inventa datos: el sondeo no
 * avanza el cursor y el centro conserva su caché.
 */
@Singleton
class NotificationsRepository @Inject constructor(
    private val api: NotificationsApi,
    private val store: NotificationStore,
    private val publisher: NotificationSink,
) {
    private val _unreadCount = MutableStateFlow(0)
    val unreadCount: StateFlow<Int> = _unreadCount.asStateFlow()

    fun cachedUnreadCount(): Int = store.cachedItems().count { it.readAt == null }

    /**
     * Sondeo completo: trae lo nuevo desde el cursor, decide y publica según
     * [NotificationPolicy], publica los diferidos si ya salió la franja de silencio
     * y emite los recordatorios de inciertos envejecidos. Devuelve los avisos nuevos.
     */
    suspend fun poll(now: ZonedDateTime = ZonedDateTime.now(NotificationPolicy.PLANT_ZONE)): List<NotificationItemDto> {
        val cursor = store.cursor()
        val response = runCatchingCancellable { api.after(cursor) }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body() ?: run {
            flushDeferred(now)
            publishDueReminders(now.toInstant())
            return emptyList()
        }
        _unreadCount.value = response.unreadCount
        val fresh = response.items
        if (fresh.isNotEmpty()) {
            val merged = (store.cachedItems() + fresh).distinctBy { it.id }
            store.saveCachedItems(merged)
            store.saveCursor(fresh.maxOf { it.id })
            val deferred = store.deferredIds().toMutableSet()
            fresh.forEach { item ->
                when (val decision = NotificationPolicy.decide(item, now)) {
                    PublishDecision.PUBLISH_ALERT, PublishDecision.PUBLISH_SILENT ->
                        publisher.publish(item, decision)
                    PublishDecision.DEFER_UNTIL_MORNING -> deferred += item.id
                    PublishDecision.CENTER_ONLY -> Unit
                }
            }
            store.saveDeferredIds(deferred)
        }
        flushDeferred(now)
        publishDueReminders(now.toInstant())
        return fresh
    }

    /** Al salir de la franja de silencio, lo diferido por fin suena (si sigue sin leer). */
    fun flushDeferred(now: ZonedDateTime) {
        if (NotificationPolicy.isQuietHours(now)) return
        val deferred = store.deferredIds()
        if (deferred.isEmpty()) return
        val byId = store.cachedItems().associateBy { it.id }
        val remaining = mutableSetOf<Int>()
        deferred.forEach { id ->
            val item = byId[id]
            when {
                item == null -> remaining += id // aún no está en caché: se reintenta en el próximo sondeo
                item.readAt != null -> Unit // ya leído en el centro: no molestar
                else -> publisher.publish(item, PublishDecision.PUBLISH_ALERT)
            }
        }
        store.saveDeferredIds(remaining)
    }

    /** Recordatorio silencioso de incierto ≥4 h sin resolver y sin leer: una sola vez por aviso. */
    fun publishDueReminders(now: Instant) {
        val reminded = store.remindedIds().toMutableSet()
        var changed = false
        store.cachedItems().forEach { item ->
            if (item.id in reminded) return@forEach
            if (NotificationPolicy.isUncertainReminderDue(item, now)) {
                publisher.publishUncertainReminder(item)
                reminded += item.id
                changed = true
            }
        }
        if (changed) store.saveRemindedIds(reminded)
    }

    /** Una página del centro, descendente. Sin red, la primera página es la caché. */
    suspend fun loadCenter(beforeId: Int?, limit: Int = 50): List<NotificationItemDto>? {
        val response = runCatchingCancellable { api.before(beforeId, limit) }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body()
        if (response == null) {
            return if (beforeId == null) store.cachedItems() else null
        }
        _unreadCount.value = response.unreadCount
        if (beforeId == null) {
            store.saveCachedItems(response.items)
            response.items.maxOfOrNull { it.id }?.let { store.saveCursor(it) }
        } else {
            store.saveCachedItems((store.cachedItems() + response.items).distinctBy { it.id })
        }
        return response.items
    }

    suspend fun markRead(id: Int): Boolean {
        val response = runCatchingCancellable { api.markRead(id) }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body() ?: return false
        _unreadCount.value = response.unreadCount
        store.saveCachedItems(
            store.cachedItems().map { if (it.id == id) response.item else it },
        )
        store.saveDeferredIds(store.deferredIds() - id)
        return true
    }

    suspend fun markAllRead(): Boolean {
        val response = runCatchingCancellable { api.markAllRead() }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body() ?: return false
        _unreadCount.value = response.unreadCount
        val nowIso = Instant.now().toString()
        store.saveCachedItems(store.cachedItems().map { it.copy(readAt = it.readAt ?: nowIso) })
        store.saveDeferredIds(emptySet())
        return true
    }

    fun findCached(id: Int): NotificationItemDto? = store.cachedItems().firstOrNull { it.id == id }

    /** I4: publica el aviso silencioso de actualización solo la primera vez por versión. */
    fun notifyUpdateAvailableOnce(version: String) {
        if (!NotificationPolicy.shouldNotifyUpdate(store.lastUpdateNotifiedVersion(), version)) return
        publisher.publishUpdateAvailable(version)
        store.saveLastUpdateNotifiedVersion(version)
    }
}
