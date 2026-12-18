package com.trindade.app.network

import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * Buzón de avisos por usuario (MVP Vía 1, backend rev. 24).
 *
 * Escrito a mano, como [MassasApi]/[SalidaApi], y NO desde el cliente generado de
 * `contract/`: el contrato OpenAPI ya publica estos endpoints, pero generar el cliente
 * Kotlin obligaría a regenerar todo el artefacto `contract/` para tres operaciones y
 * fijaría formas de llamada ajenas a esta pantalla. Aquí los DTO son propios y
 * `@Serializable`, con la misma convención que el resto de `network/` (la autoridad es
 * el servidor; cada método devuelve [Response] para distinguir rechazo de ausencia).
 */
@Serializable
data class NotificationPayloadDto(
    val side: String? = null,
    val attemptId: String? = null,
    val movementDate: String? = null,
    val productName: String? = null,
    val productCode: String? = null,
    val quantity: Double? = null,
    val unitCount: Int? = null,
    val entLan: Int? = null,
    val launchId: Int? = null,
    val movementId: Int? = null,
    val counts: NotificationCountsDto? = null,
)

@Serializable
data class NotificationCountsDto(
    val launched: Int = 0,
    val confirmed: Int = 0,
    val pending: Int = 0,
    val errors: Int = 0,
)

@Serializable
data class NotificationItemDto(
    val id: Int,
    val type: String,
    val severity: String,
    val title: String,
    val body: String,
    val createdAt: String,
    val readAt: String? = null,
    val payload: NotificationPayloadDto = NotificationPayloadDto(),
)

@Serializable
data class NotificationListResponseDto(
    val items: List<NotificationItemDto> = emptyList(),
    val unreadCount: Int = 0,
)

@Serializable
data class NotificationReadResponseDto(
    val item: NotificationItemDto,
    val unreadCount: Int = 0,
)

@Serializable
data class NotificationReadAllResponseDto(
    val updated: Int = 0,
    val unreadCount: Int = 0,
)

interface NotificationsApi {
    /** Sondeo: solo avisos con id mayor que [afterId], ascendentes. */
    @GET("api/notifications")
    suspend fun after(@Query("afterId") afterId: Int): Response<NotificationListResponseDto>

    /** Centro de avisos: página descendente (máx. 100, def. 50 en el servidor). */
    @GET("api/notifications")
    suspend fun before(
        @Query("beforeId") beforeId: Int?,
        @Query("limit") limit: Int,
    ): Response<NotificationListResponseDto>

    @POST("api/notifications/{id}/read")
    suspend fun markRead(@Path("id") id: Int): Response<NotificationReadResponseDto>

    @POST("api/notifications/read-all")
    suspend fun markAllRead(): Response<NotificationReadAllResponseDto>
}
