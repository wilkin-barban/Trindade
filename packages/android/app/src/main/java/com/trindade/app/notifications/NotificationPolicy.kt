package com.trindade.app.notifications

import com.trindade.app.network.NotificationItemDto
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** Canal destino de una decisión de publicación. */
enum class NotificationChannelKind { ALERT, CONFIRMATION, NONE }

enum class PublishDecision { PUBLISH_ALERT, PUBLISH_SILENT, CENTER_ONLY, DEFER_UNTIL_MORNING }

/**
 * Política pura de notificaciones (patrón `UpdateDetector`): sin Android, sin red,
 * sin reloj del sistema. Todo lo que decide «qué suena, cuándo y agrupado cómo»
 * vive aquí y se prueba en JVM.
 *
 * Reglas (diseño §§4–6, decisiones de Wilkin):
 * - severity `alert` → canal alto; `silent` → canal bajo; `center` → solo centro.
 * - Horas de silencio 22:00–06:00 America/Sao_Paulo: las alertas se difieren al
 *   centro y se publican al salir de la franja, EXCEPTO `possible_duplicate`.
 * - Agrupación por intento: un `attemptId` = una notificación (id y groupKey
 *   derivados del intento); un segundo evento del mismo intento la sustituye.
 * - Recordatorio de incierto: `dispatch_uncertain` sin leer y con ≥4 h, una sola
 *   vez por aviso (el «una sola vez» lo persiste el store; aquí solo se decide).
 */
object NotificationPolicy {

    val PLANT_ZONE: ZoneId = ZoneId.of("America/Sao_Paulo")

    val QUIET_START: LocalTime = LocalTime.of(22, 0)
    val QUIET_END: LocalTime = LocalTime.of(6, 0)

    val UNCERTAIN_REMINDER_AFTER: Duration = Duration.ofHours(4)

    const val TYPE_POSSIBLE_DUPLICATE = "possible_duplicate"
    const val TYPE_DISPATCH_UNCERTAIN = "dispatch_uncertain"

    fun channelForSeverity(severity: String): NotificationChannelKind = when (severity) {
        "alert" -> NotificationChannelKind.ALERT
        "silent" -> NotificationChannelKind.CONFIRMATION
        else -> NotificationChannelKind.NONE // "center" y cualquier valor futuro: no interrumpir
    }

    fun channelFor(item: NotificationItemDto): NotificationChannelKind = channelForSeverity(item.severity)

    fun isQuietHours(now: ZonedDateTime): Boolean {
        val local = now.withZoneSameInstant(PLANT_ZONE).toLocalTime()
        // Franja que cruza medianoche: 22:00–23:59 y 00:00–05:59.
        return !local.isBefore(QUIET_START) || local.isBefore(QUIET_END)
    }

    fun decide(item: NotificationItemDto, now: ZonedDateTime): PublishDecision =
        when (channelFor(item)) {
            NotificationChannelKind.NONE -> PublishDecision.CENTER_ONLY
            NotificationChannelKind.CONFIRMATION -> PublishDecision.PUBLISH_SILENT
            NotificationChannelKind.ALERT ->
                if (isQuietHours(now) && item.type != TYPE_POSSIBLE_DUPLICATE) {
                    PublishDecision.DEFER_UNTIL_MORNING
                } else {
                    PublishDecision.PUBLISH_ALERT
                }
        }

    /** Clave de agrupación: el intento manda; sin intento, el aviso es su propio grupo. */
    fun groupKey(item: NotificationItemDto): String =
        item.payload.attemptId?.takeIf { it.isNotBlank() }?.let { "attempt:$it" } ?: "notif:${item.id}"

    /**
     * Id de la notificación del sistema: estable por intento, para que el segundo
     * evento de un viaje sustituya a la primera en vez de apilar otra.
     */
    fun systemNotificationId(item: NotificationItemDto): Int =
        groupKey(item).hashCode()

    fun reminderSystemNotificationId(item: NotificationItemDto): Int =
        ("reminder:" + groupKey(item)).hashCode()

    fun updateSystemNotificationId(version: String): Int = ("app-update:$version").hashCode()

    /**
     * ¿Toca recordatorio silencioso de incierto envejecido? Solo decide; el llamador
     * comprueba además que el store no lo haya enviado ya para este aviso.
     */
    fun isUncertainReminderDue(item: NotificationItemDto, now: Instant): Boolean {
        if (item.type != TYPE_DISPATCH_UNCERTAIN) return false
        if (item.readAt != null) return false
        val created = runCatching { Instant.parse(item.createdAt) }.getOrNull() ?: return false
        return Duration.between(created, now) >= UNCERTAIN_REMINDER_AFTER
    }

    /** I4: una notificación silenciosa por versión, no una por chequeo. */
    fun shouldNotifyUpdate(lastNotifiedVersion: String?, version: String): Boolean =
        version.isNotBlank() && lastNotifiedVersion != version
}
