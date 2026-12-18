package com.trindade.app.notifications

import com.trindade.app.network.NotificationItemDto
import com.trindade.app.network.NotificationPayloadDto
import java.time.Instant
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationPolicyTest {

    private fun item(
        id: Int = 1,
        type: String = "dispatch_failed",
        severity: String = "alert",
        attemptId: String? = "att-1",
        createdAt: String = "2026-12-17T12:00:00Z",
        readAt: String? = null,
    ) = NotificationItemDto(
        id = id,
        type = type,
        severity = severity,
        title = "t",
        body = "b",
        createdAt = createdAt,
        readAt = readAt,
        payload = NotificationPayloadDto(attemptId = attemptId),
    )

    private fun plantTime(iso: String): ZonedDateTime =
        ZonedDateTime.ofInstant(Instant.parse(iso), NotificationPolicy.PLANT_ZONE)

    @Test
    fun severityMapsToChannel() {
        assertEquals(NotificationChannelKind.ALERT, NotificationPolicy.channelForSeverity("alert"))
        assertEquals(NotificationChannelKind.CONFIRMATION, NotificationPolicy.channelForSeverity("silent"))
        assertEquals(NotificationChannelKind.NONE, NotificationPolicy.channelForSeverity("center"))
        // Un valor futuro no interrumpe: cae al centro.
        assertEquals(NotificationChannelKind.NONE, NotificationPolicy.channelForSeverity("unknown"))
    }

    @Test
    fun centerAndSilentDecisionsIgnoreQuietHours() {
        val night = plantTime("2026-12-17T02:00:00Z") // 23:00 del 16 en São Paulo
        assertEquals(
            PublishDecision.CENTER_ONLY,
            NotificationPolicy.decide(item(severity = "center", type = "dispatch_confirmed"), night),
        )
        assertEquals(
            PublishDecision.PUBLISH_SILENT,
            NotificationPolicy.decide(item(severity = "silent", type = "erp_credential_missing"), night),
        )
    }

    @Test
    fun groupingIsOneNotificationPerAttempt() {
        val first = item(id = 10, attemptId = "att-9")
        val second = item(id = 11, type = "uncertain_resolved_present", attemptId = "att-9")
        assertEquals(NotificationPolicy.groupKey(first), NotificationPolicy.groupKey(second))
        assertEquals(
            NotificationPolicy.systemNotificationId(first),
            NotificationPolicy.systemNotificationId(second),
        )
        val other = item(id = 12, attemptId = "att-10")
        assertNotEquals(NotificationPolicy.systemNotificationId(first), NotificationPolicy.systemNotificationId(other))
        // Sin intento, cada aviso es su propio grupo.
        assertEquals("notif:7", NotificationPolicy.groupKey(item(id = 7, attemptId = null)))
    }

    @Test
    fun quietHoursDeferAlertsExceptPossibleDuplicate() {
        // 01:30Z = 22:30 en São Paulo (UTC-3): dentro de la franja.
        val inQuiet = plantTime("2026-12-17T01:30:00Z")
        assertTrue(NotificationPolicy.isQuietHours(inQuiet))
        assertEquals(
            PublishDecision.DEFER_UNTIL_MORNING,
            NotificationPolicy.decide(item(), inQuiet),
        )
        assertEquals(
            PublishDecision.PUBLISH_ALERT,
            NotificationPolicy.decide(item(type = "possible_duplicate"), inQuiet),
        )
        // 15:00Z = 12:00 en São Paulo: fuera.
        val noon = plantTime("2026-12-17T15:00:00Z")
        assertFalse(NotificationPolicy.isQuietHours(noon))
        assertEquals(PublishDecision.PUBLISH_ALERT, NotificationPolicy.decide(item(), noon))
        // Bordes: 06:00 planta = 09:00Z ya publica; 22:00 planta = 01:00Z ya difiere.
        assertFalse(NotificationPolicy.isQuietHours(plantTime("2026-12-17T09:00:00Z")))
        assertTrue(NotificationPolicy.isQuietHours(plantTime("2026-12-17T01:00:00Z")))
    }

    @Test
    fun uncertainReminderDueAfterFourHoursUnreadOnly() {
        val uncertain = item(type = "dispatch_uncertain", createdAt = "2026-12-17T10:00:00Z")
        val threeHours = Instant.parse("2026-12-17T13:00:00Z")
        val fourHours = Instant.parse("2026-12-17T14:00:00Z")
        assertFalse(NotificationPolicy.isUncertainReminderDue(uncertain, threeHours))
        assertTrue(NotificationPolicy.isUncertainReminderDue(uncertain, fourHours))
        // Leído o de otro tipo: nunca.
        assertFalse(
            NotificationPolicy.isUncertainReminderDue(
                uncertain.copy(readAt = "2026-12-17T11:00:00Z"),
                fourHours,
            ),
        )
        assertFalse(
            NotificationPolicy.isUncertainReminderDue(
                item(type = "dispatch_failed", createdAt = "2026-12-17T10:00:00Z"),
                fourHours,
            ),
        )
    }

    @Test
    fun updateNotificationIsOncePerVersion() {
        assertTrue(NotificationPolicy.shouldNotifyUpdate(null, "0.9.0"))
        assertTrue(NotificationPolicy.shouldNotifyUpdate("0.8.0", "0.9.0"))
        assertFalse(NotificationPolicy.shouldNotifyUpdate("0.9.0", "0.9.0"))
        assertFalse(NotificationPolicy.shouldNotifyUpdate(null, ""))
    }

    @Test
    fun cursorKeysArePerUser() {
        val a = NotificationStoreKeys.keyFor(7, NotificationStoreKeys.CURSOR)
        val b = NotificationStoreKeys.keyFor(8, NotificationStoreKeys.CURSOR)
        assertEquals("u7:notif:cursor", a)
        assertNotEquals(a, b)
        // Sin sesión no hay clave: fail-closed, como el resto del estado Fase 3.
        assertEquals(null, NotificationStoreKeys.keyFor(null, NotificationStoreKeys.CURSOR))
        assertEquals(null, NotificationStoreKeys.keyFor(0, NotificationStoreKeys.CURSOR))
    }
}
