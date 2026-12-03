package com.trindade.app.network

import com.trindade.app.contract.models.MassasReportDayView
import com.trindade.app.contract.models.MassasTabletAckResponse
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query

@Serializable
data class MassaProductTotal(
    val code: String,
    val name: String,
    val unitsPerBox: Int,
    val totalBoxes: Int,
    val totalUnits: Int,
)

@Serializable
data class MassaIndividualLaunch(
    val id: Int,
    @SerialName("launch_date") val launchDate: String = "",
    val date: String = "",
    @SerialName("product_code") val productCode: String,
    @SerialName("product_name") val productName: String = "",
    val boxes: Int,
    val units: Int,
    @SerialName("user_id") val userId: Int,
    val username: String = "",
    @SerialName("display_name") val displayName: String = "",
    /** El asiento del ERP del que salió este lanzamiento; nulo cuando se cargó acá a mano. */
    @SerialName("ent_lan") val entLan: Int? = null,
    /** Alguien dijo que ya está cargado en la tablet. Vive en el servidor desde la revisión 15. */
    @SerialName("tablet_acked") val tabletAcked: Boolean = false,
    @SerialName("created_at") val createdAt: String = "",
    @SerialName("updated_at") val updatedAt: String = "",
)

@Serializable
data class MassasLaunchDayView(
    val date: String,
    val products: List<MassaProductTotal> = emptyList(),
    val launches: List<MassaIndividualLaunch> = emptyList(),
    val totalBoxes: Int = 0,
    val totalUnits: Int = 0,
)

/**
 * Una línea del lote.
 *
 * El operario viaja en el ítem cuando el lote mezcla gente: dos personas tipeando en la misma tableta son una
 * sola petición, y el dueño de cada asiento es quien escribió esa línea, no quien apretó enviar. La tableta que
 * manda una sola persona puede seguir firmándolo a nivel del cuerpo, como antes.
 */
@Serializable
data class CreateMassasLaunchItem(
    @SerialName("product_code") val productCode: String,
    val boxes: Int,
    @SerialName("operator_name") val operatorName: String? = null,
)

@Serializable
data class CreateMassasLaunchRequest(
    val date: String,
    /**
     * El asiento del que sale esta importación y el operario que la tableta escribió. Los dos viajan
     * juntos o no viajan: sin ellos el lanzamiento queda a nombre de quien apretó el botón y no hay con
     * qué conciliarlo.
     */
    @SerialName("ent_lan") val entLan: Int? = null,
    @SerialName("operator_name") val operatorName: String? = null,
    val items: List<CreateMassasLaunchItem>,
)

@Serializable
data class CreateMassasLaunchResponse(
    val created: List<MassaIndividualLaunch> = emptyList(),
)

@Serializable
data class UpdateMassasLaunchRequest(
    val boxes: Int,
)

@Serializable
data class DeleteMassasLaunchResponse(
    val ok: Boolean = true,
)

@Serializable
data class MassaHistoryDay(
    val date: String,
    val productsCount: Int,
    val totalBoxes: Int,
    val totalUnits: Int,
    val operatorsCount: Int,
)

@Serializable
data class MassasHistoryResponse(
    val days: List<MassaHistoryDay> = emptyList(),
)

/** One stored ERP seat, as the backend keeps the day's snapshot. */
@Serializable
data class AeroStoredMovement(
    @SerialName("ent_lan") val entLan: Int,
    @SerialName("product_code") val productCode: String,
    @SerialName("product_desc") val productDesc: String,
    val quantity: Double,
    @SerialName("entry_date") val entryDate: String,
    @SerialName("operator_name") val operatorName: String,
    @SerialName("movement_type") val movementType: String,
    /** The account the seat belongs to, or null when the name on it belongs to nobody here. */
    @SerialName("owner_user_id") val ownerUserId: Int? = null,
    /** `active`, `inactive` or `missing`: an inactive account is not a name to create. */
    @SerialName("owner_status") val ownerStatus: String? = null,
)

@Serializable
data class AeroMovementsSnapshotRequest(
    val date: String,
    val movements: List<AeroStoredMovement>,
)

/** What the backend counted with its two lenses: the same snapshot, read by two screens. */
@Serializable
data class AeroMovementsSaved(
    val saved: Int = 0,
    val massas: Int = 0,
    val insumos: Int = 0,
)

@Serializable
data class AeroMovementsStoredDay(
    val date: String,
    val movements: List<AeroStoredMovement> = emptyList(),
    @SerialName("syncedAt") val syncedAt: String? = null,
)

/** One audit line, in the shape the integration log accepts. */
@Serializable
data class AeroAuditLogRequest(
    val event: String,
    val destinationUrl: String,
    val phase: String? = null,
    val httpStatus: Int? = null,
    val durationMs: Long? = null,
    val note: String? = null,
    /** Which app wrote the line. The log has three authors and the reader should not have to infer it. */
    val client: String? = null,
    /** Correlates the lines of one attempt, so a failure and its retry are readable together. */
    val attemptId: String? = null,
    /** Stable code first, detail after: the column is filtered by `grep AERO_`. */
    val error: String? = null,
    /** The launch this line is about, when it is about one. */
    val launchId: Int? = null,
    /** The APK that wrote the line, so a behavior can be attributed to a build. */
    val appVersion: String? = null,
    val buildNumber: Int? = null,
)

/**
 * Endpoints for the massas launch module, plus the two calls that make the day's ERP mirror visible.
 *
 * The mirror lives on the backend on purpose: the phone reads the ERP once and stores the whole day there, so
 * the web and the tablet read the same snapshot instead of each keeping its own idea of the morning.
 */
interface MassasApi {
    @GET("api/massas-launch")
    suspend fun day(@Query("date") date: String): Response<MassasLaunchDayView>

    @POST("api/massas-launch")
    suspend fun createLaunch(@Body request: CreateMassasLaunchRequest): Response<CreateMassasLaunchResponse>

    @PUT("api/massas-launch/{id}")
    suspend fun updateLaunch(
        @Path("id") id: Int,
        @Body request: UpdateMassasLaunchRequest,
    ): Response<MassaIndividualLaunch>

    @DELETE("api/massas-launch/{id}")
    suspend fun deleteLaunch(@Path("id") id: Int): Response<DeleteMassasLaunchResponse>

    /** The day as the report reads it: launches here plus the tablet production that reconciles with them. */
    /**
     * La palabra del operario sobre la tablet, en el servidor.
     *
     * `POST` la escribe, `DELETE` la retira. Antes vivía en las preferencias del teléfono, así que la web no la
     * veía: los dos clientes podían discrepar para siempre sobre la misma fila.
     */
    @POST("api/massas-launch/{id}/tablet-ack")
    suspend fun setTabletAck(@Path("id") id: Int): Response<MassasTabletAckResponse>

    @DELETE("api/massas-launch/{id}/tablet-ack")
    suspend fun clearTabletAck(@Path("id") id: Int): Response<MassasTabletAckResponse>

    @GET("api/massas-launch/report")
    suspend fun reportDay(@Query("date") date: String): Response<MassasReportDayView>

    @GET("api/massas-launch/history")
    suspend fun history(): Response<MassasHistoryResponse>

    /** Stores the day exactly as the ERP answered it; the lenses are counted server-side. */
    @POST("api/integration/aero/movements")
    suspend fun saveMovements(
        @Body request: AeroMovementsSnapshotRequest,
        @Header("X-Trindade-Client") client: String = "android",
    ): Response<AeroMovementsSaved>

    @GET("api/integration/aero/movements")
    suspend fun storedMovements(@Query("date") date: String): Response<AeroMovementsStoredDay>

    /**
     * Reclama el lanzamiento antes de escribirlo en el ERP.
     *
     * El teléfono escribe directo en Aero32, así que el puente no lo cubre: sin este paso, un Administrador que
     * envía la misma fila desde la web crea un segundo asiento, que es lo que pasó el 2026-11-30. Un `409` trae
     * el motivo en `code`: `AERO_BRIDGE_ALREADY_SENT` o `AERO_BRIDGE_IN_FLIGHT`.
     *
     * [attemptId] viaja como `X-Trindade-Attempt`: es el intento en curso del viaje, el que el servidor anota cuando
     * el reclamo no concede nada. Null lo omite, y el servidor guarda el campo nulo como antes.
     */
    @POST("api/integration/aero/dispatch-claims")
    suspend fun claimDispatch(
        @Body request: AeroDispatchClaimRequest,
        @Header("X-Trindade-Attempt") attemptId: String? = null,
    ): Response<AeroDispatchClaimResponse>

    /** Suelta el reclamo de un envío que no llegó, para que la fila se pueda reintentar ya. */
    @POST("api/integration/aero/dispatch-claims/release")
    suspend fun releaseDispatchClaim(@Body request: AeroDispatchReleaseRequest): Response<Unit>

    /** Every integration event, under this operator's own identity (S19). */
    @POST("api/integration/aero/log")
    suspend fun logEvent(@Body request: AeroAuditLogRequest): Response<Unit>
}

/** El reclamo de despacho: los lanzamientos que este dispositivo va a escribir en el ERP. */
@Serializable
data class AeroDispatchClaimRequest(
    @SerialName("launchIds") val launchIds: List<Int>,
)

/** Lo que el servidor concedió. Una lista vacía no ocurre: el rechazo llega como `409`. */
@Serializable
data class AeroDispatchClaimResponse(
    @SerialName("claimed") val claimed: List<Int> = emptyList(),
)

/** Libera el reclamo de los lanzamientos cuyo viaje no llegó al ERP. */
@Serializable
data class AeroDispatchReleaseRequest(
    @SerialName("launchIds") val launchIds: List<Int>,
)
