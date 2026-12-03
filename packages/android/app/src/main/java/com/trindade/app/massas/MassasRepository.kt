package com.trindade.app.massas

import com.trindade.app.network.CreateMassasLaunchItem
import com.trindade.app.network.CreateMassasLaunchRequest
import com.trindade.app.network.MassaHistoryDay
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.AeroDispatchClaimRequest
import com.trindade.app.network.AeroDispatchReleaseRequest
import com.trindade.app.network.MassasApi
import com.trindade.app.network.AeroMovementsStoredDay
import com.trindade.app.contract.models.MassasReportDayView
import com.trindade.app.network.MassasLaunchDayView
import com.trindade.app.network.UpdateMassasLaunchRequest
import com.trindade.app.network.runCatchingCancellable
import com.trindade.app.aero.aeroAttemptInCourse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import javax.inject.Inject
import javax.inject.Singleton
import retrofit2.Response
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

sealed interface MassasWriteResult {
    /**
     * `created` carries the rows this write produced, when the backend answers with them.
     *
     * The ERP dispatch needs their ids for `ENT_OBS`, and looking them up by product and operator afterwards
     * would pick the wrong row when the same operator launches the same product twice in one day.
     */
    data class Saved(
        val view: MassasLaunchDayView,
        val created: List<MassaIndividualLaunch> = emptyList(),
    ) : MassasWriteResult
    /**
     * A refusal the backend explained.
     *
     * The status alone says `409`, and `409` is not a reason: `errorCode` is the semantic field the backend
     * sends (`MASSAS_HISTORY_FROZEN`, …) and `message` is its Portuguese sentence. Both are optional because a
     * proxy or a 500 may answer with a body nobody can read, and the screen still has to say something.
     */
    data class Refused(
        val statusCode: Int,
        val errorCode: String? = null,
        val message: String? = null,
    ) : MassasWriteResult
    data object Unreachable : MassasWriteResult
}

/**
 * The one read the report screens need, as its own contract.
 *
 * A narrow interface rather than the whole repository, so a report view model can be built in a test without a
 * second API fake, and so the card's absence of a source is expressible: no source, no card.
 */
interface MassasDaySource {
    suspend fun reportDay(date: String): com.trindade.app.contract.models.MassasReportDayView?
}

@Singleton
open class MassasRepository @Inject constructor(
    private val api: MassasApi,
) : MassasDaySource {
    /**
     * Escribe o retira el ack de la tablet en el servidor.
     *
     * Devuelve true cuando el servidor aceptó. Un 403 (lanzamiento ajeno) o un 409 (día cerrado) llegan como
     * false: la pantalla no puede fingir que la fila cambió.
     */
    open suspend fun setTabletAck(launchId: Int, acked: Boolean): Boolean =
        runCatchingCancellable {
            if (acked) api.setTabletAck(launchId) else api.clearTabletAck(launchId)
        }.getOrNull()?.isSuccessful == true

    open suspend fun day(date: String): MassasLaunchDayView? =
        runCatchingCancellable { api.day(date) }
            .getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()

    /** The day the report card draws: one read, no reconciliation work on the phone. */
    override suspend fun reportDay(date: String): MassasReportDayView? =
        runCatchingCancellable { api.reportDay(date) }
            .getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()

    /**
     * Reclama el despacho antes de escribir en el ERP y contesta qué pasó.
     *
     * `AlreadySent` y `InFlight` no son fallos de red: son la respuesta del servidor a un envío que ya existe, y el
     * operario tiene que verlas como tales en vez de reintentar.
     *
     * [attemptId] es el intento del viaje que reclama, y viaja como `X-Trindade-Attempt`: la auditoría del servidor
     * lo guarda en la línea de un reclamo que no concede nada. Cuando no se pasa -- una llamada que no nace de un
     * viaje -- se lee el intento que la corrutina tenga abierto, y si no hay ninguno el header se omite.
     */
    open suspend fun claimDispatch(
        launchIds: List<Int>,
        attemptId: String? = null,
    ): DispatchClaim = withContext(Dispatchers.IO) {
        val attempt = attemptId ?: aeroAttemptInCourse()
        val response = runCatchingCancellable {
            api.claimDispatch(AeroDispatchClaimRequest(launchIds), attempt)
        }.getOrNull()
            ?: return@withContext DispatchClaim.Unknown
        when {
            response.isSuccessful -> DispatchClaim.Claimed
            response.code() == 409 -> {
                val code = runCatching { response.errorBody()?.string() }.getOrNull().orEmpty()
                when {
                    code.contains("AERO_BRIDGE_ALREADY_SENT") -> DispatchClaim.AlreadySent
                    code.contains("AERO_BRIDGE_IN_FLIGHT") -> DispatchClaim.InFlight
                    else -> DispatchClaim.Unknown
                }
            }
            response.code() == 403 -> DispatchClaim.NotOwner
            else -> DispatchClaim.Unknown
        }
    }

    open suspend fun history(): List<MassaHistoryDay>? =
        runCatchingCancellable { api.history() }
            .getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()
            ?.days

    /**
     * The plant's day as the backend stored it.
     *
     * Read from Trindade rather than from the ERP: this call must work with no factory Wi-Fi, which is the
     * whole reason the snapshot is kept server-side.
     */
    open suspend fun storedAeroMovements(date: String): AeroMovementsStoredDay? =
        runCatchingCancellable { api.storedMovements(date) }
            .getOrNull()
            ?.takeIf { it.isSuccessful }
            ?.body()

    open suspend fun createLaunch(
        date: String,
        items: List<CreateMassasLaunchItem>,
        entLan: Int? = null,
        operatorName: String? = null,
    ): MassasWriteResult {
        val response = runCatchingCancellable {
            api.createLaunch(
                CreateMassasLaunchRequest(
                    date = date,
                    entLan = entLan,
                    operatorName = operatorName,
                    items = items,
                ),
            )
        }.getOrNull() ?: return MassasWriteResult.Unreachable

        if (response.isSuccessful) {
            val created = response.body()?.created.orEmpty()
            val refreshedDay = day(date)
            return MassasWriteResult.Saved(
                view = refreshedDay ?: MassasLaunchDayView(
                    date = date,
                    products = emptyList(),
                    launches = emptyList(),
                ),
                created = created,
            )
        }
        return refusalOf(response)
    }

    open suspend fun updateLaunch(id: Int, boxes: Int, date: String? = null): MassasWriteResult {
        val response = runCatchingCancellable {
            api.updateLaunch(id, UpdateMassasLaunchRequest(boxes = boxes))
        }.getOrNull() ?: return MassasWriteResult.Unreachable

        if (response.isSuccessful) {
            val targetDate = date ?: response.body()?.launchDate ?: response.body()?.date
            val refreshedDay = if (!targetDate.isNullOrEmpty()) day(targetDate) else null
            return if (refreshedDay != null) {
                MassasWriteResult.Saved(refreshedDay)
            } else {
                MassasWriteResult.Saved(
                    MassasLaunchDayView(
                        date = targetDate ?: "",
                        products = emptyList(),
                        launches = emptyList(),
                    ),
                )
            }
        }
        return refusalOf(response)
    }

    open suspend fun deleteLaunch(id: Int, date: String? = null): MassasWriteResult {
        val response = runCatchingCancellable {
            api.deleteLaunch(id)
        }.getOrNull() ?: return MassasWriteResult.Unreachable

        if (response.isSuccessful) {
            val refreshedDay = if (!date.isNullOrEmpty()) day(date) else null
            return if (refreshedDay != null) {
                MassasWriteResult.Saved(refreshedDay)
            } else {
                MassasWriteResult.Saved(
                    MassasLaunchDayView(
                        date = date ?: "",
                        products = emptyList(),
                        launches = emptyList(),
                    ),
                )
            }
        }
        return refusalOf(response)
    }

    /**
     * Reads what the backend said about the refusal.
     *
     * The body is consumed once and a body nobody can parse is not an error of its own: the row keeps the
     * status code, which is what the screen falls back to when there is no sentence to repeat.
     */
    private fun refusalOf(response: Response<*>): MassasWriteResult.Refused {
        val raw = runCatching { response.errorBody()?.string() }.getOrNull().orEmpty()
        val parsed = runCatching { errorJson.decodeFromString<ApiErrorBody>(raw) }.getOrNull()
        return MassasWriteResult.Refused(
            statusCode = response.code(),
            errorCode = parsed?.code?.takeIf { it.isNotBlank() },
            message = parsed?.error?.takeIf { it.isNotBlank() },
        )
    }

    @Serializable
    private data class ApiErrorBody(val error: String? = null, val code: String? = null)

    /**
     * Suelta el reclamo de un lanzamiento cuyo viaje no llegó.
     *
     * Sin esto el reclamo vive diez minutos y la fila dice «otro dispositivo lo está enviando» por un envío que
     * falló: el operario no puede reintentar y el mensaje es falso.
     */
    open suspend fun releaseDispatchClaim(launchIds: List<Int>) {
        withContext(Dispatchers.IO) {
            runCatchingCancellable { api.releaseDispatchClaim(AeroDispatchReleaseRequest(launchIds)) }
            Unit
        }
    }

    private companion object {
        private val errorJson = Json { ignoreUnknownKeys = true; explicitNulls = false }
    }
}


/** Resultado de reclamar el despacho de un lanzamiento. */
sealed interface DispatchClaim {
    data object Claimed : DispatchClaim
    data object AlreadySent : DispatchClaim
    data object InFlight : DispatchClaim
    data object NotOwner : DispatchClaim
    data object Unknown : DispatchClaim
}
