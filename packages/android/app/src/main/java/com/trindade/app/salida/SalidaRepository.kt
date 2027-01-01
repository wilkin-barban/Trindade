package com.trindade.app.salida

import okhttp3.RequestBody.Companion.toRequestBody

import okhttp3.MediaType.Companion.toMediaType

import okhttp3.MultipartBody

import com.trindade.app.aero.AeroAudit
import com.trindade.app.aero.AeroAuditAttempt
import com.trindade.app.aero.AeroAutoReadOutcome
import com.trindade.app.aero.AeroFailure
import com.trindade.app.aero.AeroFailureCode
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroRawMovementsResult
import com.trindade.app.aero.AeroSnapshotSave
import com.trindade.app.aero.aeroEndpointAllowed
import com.trindade.app.aero.aeroServerBodyAllowed
import com.trindade.app.aero.aeroEndpoint
import com.trindade.app.aero.auditCode
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroWriteResult
import com.trindade.app.aero.failure
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaHistoryResponseDaysInner
import com.trindade.app.contract.models.SalidaErpResultRequest
import com.trindade.app.contract.models.SalidaDispatchClaim
import com.trindade.app.contract.models.SalidaDispatchClaimRequest
import com.trindade.app.contract.models.SalidaDispatchReleaseRequest
import com.trindade.app.contract.models.SalidaMovementErp
import com.trindade.app.network.ErpLockOverride
import com.trindade.app.network.SalidaApi
import com.trindade.app.network.isErpLocked
import com.trindade.app.network.isErpOverrideForbidden
import com.trindade.app.network.runCatchingCancellable
import com.trindade.app.network.toCreateRequest
import javax.inject.Inject
import com.trindade.app.di.NetworkModule.BackendClient
import com.trindade.app.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okio.Buffer
import okhttp3.Request
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

internal val salidaThumbnailSemaphore = Semaphore(3)

/** Cómo terminó el retiro de un borrador. La frase del 409 es del servidor, no de la pantalla. */
sealed interface SalidaPhotoOutcome {
    data object Saved : SalidaPhotoOutcome
    data object Limit : SalidaPhotoOutcome
    data object Failed : SalidaPhotoOutcome
}

sealed interface SalidaDeleteOutcome {
    data object Deleted : SalidaDeleteOutcome
    data class Failed(val message: String) : SalidaDeleteOutcome

    /** `409 erp.locked` sorteable: claim activo o resultado incierto. Solo admin con motivo puede override. */
    data object Locked : SalidaDeleteOutcome

    /** `409 erp.locked` con `details.absolute: true`: ya hay asiento, ni el admin lo sortea. */
    data object AbsoluteLocked : SalidaDeleteOutcome

    /** `403 erp.override_forbidden`: el override lo pidió una cuenta que no es Administrador. */
    data object OverrideForbidden : SalidaDeleteOutcome
}

/** Progreso por viaje de un despacho multi-viaje: confirmado/total y viaje actual. */
data class SalidaTripProgress(
    val sentItems: Int,
    val totalItems: Int,
    val tripIndex: Int,
    val tripCount: Int,
)

/** El código con el que el servidor niega el veredicto de un movimiento que no es del día de planta. */
const val SALIDA_OUTSIDE_TODAY = "SALIDA_OUTSIDE_TODAY"

/** El código con el que el servidor dice que otra cuenta tiene el reclamo del reenvío. */
const val SALIDA_DISPATCH_IN_FLIGHT = "SALIDA_DISPATCH_IN_FLIGHT"

/** El viaje anterior pudo grabar y no fue verificado: verificar antes de reenviar. */
const val SALIDA_ERP_UNCERTAIN = "SALIDA_ERP_UNCERTAIN"

/**
 * El código semántico del cuerpo de un error, cuando el servidor lo mandó.
 *
 * Se lee con una expresión y no con `org.json`: el `409` es un objeto plano con una clave `code`, y el parser de
 * Android no existe en las pruebas de la JVM -- ahí `JSONObject` es un stub que lanza --, así que depender de él
 * dejaría la negativa sin detectar en el único lugar donde se puede probar.
 */
internal fun salidaErrorCode(body: String?): String? {
    val code = body?.let { CODE_IN_BODY.find(it)?.groupValues?.get(1) }
    return code?.takeIf { it.isNotBlank() }
}

private val CODE_IN_BODY = Regex("\"code\"\\s*:\\s*\"([^\"]+)\"")

/** `details.absolute: true` en el cuerpo de un 409 `erp.locked`, sin depender de `org.json` en la JVM. */
internal fun salidaErrorAbsolute(body: String?): Boolean =
    body != null && Regex("\"absolute\"\\s*:\\s*true").containsMatchIn(body)

/**
 * Clasifica la negativa de borrado según el código y el marcador absoluto del servidor; null cuando el cuerpo
 * no trae una negativa ERP reconocida y el repositorio debe seguir con el mensaje genérico.
 */
internal fun salidaDeleteFailure(statusCode: Int, body: String?): SalidaDeleteOutcome? {
    val code = salidaErrorCode(body)
    return when {
        isErpOverrideForbidden(statusCode, code) -> SalidaDeleteOutcome.OverrideForbidden
        isErpLocked(statusCode, code) && salidaErrorAbsolute(body) -> SalidaDeleteOutcome.AbsoluteLocked
        isErpLocked(statusCode, code) -> SalidaDeleteOutcome.Locked
        else -> null
    }
}

/**
 * Por qué Trindade no guardó el veredicto del viaje, cuando el servidor lo dijo con un código.
 *
 * `SALIDA_OUTSIDE_TODAY` es la única negativa con frase propia: el movimiento no es del día de planta, así que
 * reintentar el envío no la resuelve. Un `5xx` o una caída de red no son esto -- el veredicto no se pudo escribir,
 * pero nadie dijo que la fecha sea el problema -- y no se disfrazan de ella.
 */
enum class SalidaErpVerdictRefusal { OUTSIDE_TODAY, RECORD_FAILED }

/** El resultado de mandar una baza al ERP, tal como la pantalla lo cuenta. */
sealed interface SalidaErpOutcome {
    /** La negativa con la que Trindade se quedó el veredicto, o null cuando el servidor no dijo nada. */
    val verdictRefusal: SalidaErpVerdictRefusal? get() = null

    data class Complete(
        val documents: Int,
        override val verdictRefusal: SalidaErpVerdictRefusal? = null,
        /** Auto-lectura con el read-attempt del plan; NotAttempted solo en fakes/legacy. */
        val autoRead: AeroAutoReadOutcome = AeroAutoReadOutcome.NotAttempted,
        val attemptId: String? = null,
        val readAttemptId: String? = null,
    ) : SalidaErpOutcome

    data class Partial(
        val sent: Int,
        val failed: Int,
        val message: String?,
        override val verdictRefusal: SalidaErpVerdictRefusal? = null,
        val attemptId: String? = null,
        val readAttemptId: String? = null,
        /** Un viaje pudo escribir y no contestó: verificar antes de reenviar lo que falta. */
        val uncertain: Boolean = false,
        val autoRead: AeroAutoReadOutcome = AeroAutoReadOutcome.NotAttempted,
    ) : SalidaErpOutcome

    data class Failed(
        val message: String?,
        override val verdictRefusal: SalidaErpVerdictRefusal? = null,
        val attemptId: String? = null,
        val readAttemptId: String? = null,
        val uncertain: Boolean = false,
        val autoRead: AeroAutoReadOutcome = AeroAutoReadOutcome.NotAttempted,
    ) : SalidaErpOutcome

    data object NotConfigured : SalidaErpOutcome
    data object Skipped : SalidaErpOutcome

    /**
     * Otra cuenta tiene el reclamo del reenvío.
     *
     * No es un fallo del ERP: la baja puede estar llegando a la empresa desde otro dispositivo, y reintentar a
     * ciegas es cómo se escribe dos veces la misma salida. La pantalla lo dice y no invita a tocar de nuevo.
     */
    data object InFlight : SalidaErpOutcome
}

/** El mismo resultado, con la negativa que el servidor contestó al guardar el veredicto. */
internal fun SalidaErpOutcome.withVerdictRefusal(refusal: SalidaErpVerdictRefusal?): SalidaErpOutcome = when {
    refusal == null -> this
    this is SalidaErpOutcome.Complete -> copy(verdictRefusal = refusal)
    this is SalidaErpOutcome.Partial -> copy(verdictRefusal = refusal)
    this is SalidaErpOutcome.Failed -> copy(verdictRefusal = refusal)
    else -> this
}

/**
 * La baja: primero Trindade, después el ERP.
 *
 * El orden no es un detalle de implementación: el movimiento queda escrito en el servidor aunque el viaje al ERP
 * falle, y lo que quedó sin mandar espera en [SalidaOutboxStore]. Una baja que existe en Trindade y no en el ERP es
 * un pendiente que el operario puede reintentar; una que solo existe en el ERP no la puede corregir nadie.
 */
@Singleton
open class SalidaRepository @Inject constructor(
    private val api: SalidaApi,
    private val erpClient: AeroErpClient,
    private val settings: AeroSettingsPort,
    private val outbox: SalidaOutboxPort,
    private val audit: SalidaAudit,
    @BackendClient private val photoClient: OkHttpClient? = null,
) {

    open suspend fun catalog(): List<SalidaCatalog.Product> = withContext(Dispatchers.IO) {
        val response = api.catalog()
        if (response.isSuccessful) {
            response.body()?.products?.map { product ->
                SalidaCatalog.Product(
                    code = product.code,
                    name = product.name,
                    block = product.block.value,
                )
            } ?: SalidaCatalog.products
        } else {
            SalidaCatalog.products
        }
    }

    /** Escribe la baja en Trindade; el ERP se entera después. */
    open suspend fun create(selection: SalidaSelection): Result<SalidaCreateResponseMovement> =
        withContext(Dispatchers.IO) {
            runCatchingCancellable {
                val response = api.create(selection.toCreateRequest())
                val movement = response.body()?.movement
                if (!response.isSuccessful || movement == null) {
                    error("HTTP ${response.code()}")
                }
                movement
            }
        }

    open fun hasPendingOutbox(movementId: Int): Boolean =
        outbox.loadFor(movementId)?.pendingCount?.let { it > 0 } == true

    /** Incertidumbre persistida: verificar contra el espejo antes de cualquier reenvío. */
    open fun hasUncertainOutbox(movementId: Int): Boolean =
        outbox.loadFor(movementId)?.uncertain == true

    /** Incertidumbre local o del servidor: verificar antes de reenviar. */
    open fun hasUncertain(movement: SalidaCreateResponseMovement): Boolean =
        hasUncertainOutbox(movement.id) || movement.erpUncertainItemIds.isNotEmpty()

    open fun pendingItemCount(movement: SalidaCreateResponseMovement?): Int {
        val fromOutbox = if (movement != null) outbox.loadFor(movement.id) else outbox.load()
        val queuedCount = fromOutbox?.pendingCount ?: 0
        return if (queuedCount > 0) queuedCount else (movement?.items?.size ?: 1).coerceAtLeast(1)
    }

    /**
     * La baja recién creada sale como intención: `itemIds` del movimiento, un claim por viaje de
     * hasta ocho y los `payloadBodies` del servidor verbatim. Sin plan válido no se escribe al ERP
     * ni se declara enviado. El operador lo nombra el payload del servidor desde el dueño local.
     */
    open suspend fun sendToErp(
        movement: SalidaCreateResponseMovement,
        username: String?,
        onProgress: (SalidaTripProgress) -> Unit = {},
    ): SalidaErpOutcome =
        withContext(Dispatchers.IO) {
            val itemIds = movement.items.map { it.id }
            if (itemIds.isEmpty()) return@withContext SalidaErpOutcome.Skipped
            val credentials = credentials()
            if (credentials == null) {
                outbox.save(SalidaOutbox(movement.id, movement.movementDate, itemIds, totalItems = itemIds.size))
                return@withContext finish(movement, SalidaErpOutcome.NotConfigured)
            }
            dispatchItems(movement.id, movement.movementDate, itemIds, credentials, priorPartial = false, onProgress = onProgress)
        }

    /**
     * Retoma lo que quedó pendiente, si hay algo.
     *
     * La cola guarda itemIds y attempts, nunca payloads: al reintentar se reclama de nuevo y el
     * servidor reconstruye los cuerpos. Una cola legacy con payloads se mapea por código de
     * producto a itemIds del movimiento; si no mapea exactamente, no se envía nada. Sin cola, la
     * intención se reconstruye desde los items de un movimiento en fallo.
     */
    open suspend fun retryPending(
        movement: SalidaCreateResponseMovement? = null,
        username: String? = null,
        onProgress: (SalidaTripProgress) -> Unit = {},
    ): SalidaErpOutcome = withContext(Dispatchers.IO) {
        val pending = if (movement != null) {
            outbox.loadFor(movement.id) ?: rebuild(movement)
        } else {
            outbox.load()
        } ?: return@withContext SalidaErpOutcome.Skipped
        // Incertidumbre persistida: el ERP pudo recibirlo. No se reenvía a ciegas; la pantalla
        // ofrece Verificar y solo lo verificado ausente vuelve por retryVerifiedMissing.
        if (pending.uncertain) {
            return@withContext SalidaErpOutcome.Failed(
                "uncertain-verify-first",
                attemptId = pending.attemptId,
                readAttemptId = pending.readAttemptId,
                uncertain = true,
            )
        }
        val credentials = credentials() ?: return@withContext SalidaErpOutcome.NotConfigured
        val resolvedItemIds = resolvePendingItemIds(pending, movement)
            ?: return@withContext SalidaErpOutcome.Failed(
                "La cola pendiente no se pudo mapear a los items del movimiento; no se envió nada al ERP.",
            )
        // Solo salen los items enviables: el incierto/confirmado del servidor
        // queda bloqueado hasta verificar, sin frenar a los fallidos ciertos.
        val blocked = movement?.erpBlockedItemIds?.toSet().orEmpty()
        val itemIds = resolvedItemIds.filterNot { it in blocked }
        if (itemIds.isNullOrEmpty()) {
            if (blocked.isNotEmpty()) {
                return@withContext SalidaErpOutcome.Failed(
                    "uncertain-verify-first",
                    attemptId = pending.attemptId,
                    readAttemptId = pending.readAttemptId,
                    uncertain = true,
                )
            }
            outbox.clearFor(pending.movementId)
            return@withContext SalidaErpOutcome.Skipped
        }
        val priorPartial = movement?.erp?.status == SalidaMovementErp.Status.partial
        dispatchItems(
            pending.movementId, pending.date, itemIds, credentials, priorPartial,
            initialPreviousAttemptId = pending.attemptId,
            totalItems = pending.totalItems.takeIf { it > 0 } ?: itemIds.size,
            onProgress = onProgress,
        )
    }

    /**
     * Reenvía lo que una verificación confirmó que el ERP no tiene, después de una transmisión
     * «enviada». Solo viajan los itemIds no conciliados.
     */
    suspend fun retryVerifiedMissing(
        movement: SalidaCreateResponseMovement,
        onProgress: (SalidaTripProgress) -> Unit = {},
    ): SalidaErpOutcome =
        withContext(Dispatchers.IO) {
            val credentials = credentials() ?: return@withContext SalidaErpOutcome.NotConfigured
            val pending = rebuild(movement, allowSent = true)
                ?: return@withContext SalidaErpOutcome.Skipped
            // Verificado ausente en el espejo: la incertidumbre se levanta y el claim se renueva
            // presentando el attempt anterior, sin reenviar lo ya confirmado/conciliado.
            dispatchItems(
                pending.movementId, pending.date, pending.itemIds, credentials, priorPartial = false,
                initialPreviousAttemptId = pending.attemptId,
                totalItems = pending.totalItems.takeIf { it > 0 } ?: pending.itemIds.size,
                onProgress = onProgress,
            )
        }

    /**
     * ItemIds pendientes de una cola: los guardados, o los de la cola legacy mapeados por código.
     * El mapeo exige un item único por código; cualquier duda devuelve null y no viaja nada.
     */
    private fun resolvePendingItemIds(
        pending: SalidaOutbox,
        movement: SalidaCreateResponseMovement?,
    ): List<Int>? {
        if (pending.legacyProductCodes.isEmpty()) return pending.itemIds
        if (movement == null || movement.id != pending.movementId) return null
        val byCode = movement.items.groupBy { normalizeProductCode(it.productCode) }
        val mapped = pending.legacyProductCodes.map { code ->
            val matches = byCode[normalizeProductCode(code)].orEmpty()
            if (matches.size != 1) return null
            matches.single().id
        }
        return (pending.itemIds + mapped).distinct()
    }

    private fun normalizeProductCode(code: String): String =
        code.trim().trimStart('0').ifBlank { "0" }

    /**
     * Los viajes del plan, fail-safe: claim/plan fallido, desconocido, timeout, 403, 409 o 5xx no
     * escribe al ERP. Release solo con rechazo definitivo sin ningún item enviado ni incertidumbre,
     * presentando el attempt vigente y después de registrar el veredicto: `erp-result` lleva el
     * `attemptId` del último plan y el servidor solo lo acepta contra el claim vigente de su
     * titular, así que sin plan no se registra veredicto alguno (nada viajó en este intento) y
     * liberar antes de registrar dejaría el veredicto sin prueba. `sent` exige plan y todos sus
     * cuerpos aceptados.
     */
    private suspend fun dispatchItems(
        movementId: Int,
        date: String,
        initialItemIds: List<Int>,
        credentials: AeroSettings,
        priorPartial: Boolean,
        initialPreviousAttemptId: String? = null,
        totalItems: Int = initialItemIds.size,
        onProgress: (SalidaTripProgress) -> Unit = {},
    ): SalidaErpOutcome {
        val total = initialItemIds.size
        val sentBase = (totalItems - initialItemIds.size).coerceAtLeast(0)
        val trips = SalidaErpPayload.trips(initialItemIds)
        var sent = 0
        var failed = 0
        var message: String? = null
        var owed = initialItemIds
        var previousAttemptId: String? = initialPreviousAttemptId
        var writeInFlight = false
        var anyWriteAttempted = false
        var lastPlan: SalidaDispatchClaim? = null
        var uncertain = false
        var definitiveOnly = true
        var claimBlocked = false
        var inFlight = false
        val sentItemIds = mutableListOf<Int>()
        val failedItemIds = mutableListOf<Int>()
        val uncertainItemIds = mutableListOf<Int>()
        // Plan inválido: su claim se libera recién después de registrar el veredicto de los
        // viajes anteriores; liberarlo en el acto borraría la prueba de ese veredicto.
        var releaseAfterRecordAttempt: String? = null

        fun persist() {
            if (owed.isEmpty()) {
                outbox.clearFor(movementId)
            } else {
                outbox.save(
                    SalidaOutbox(
                        movementId = movementId,
                        date = date,
                        itemIds = owed,
                        attemptId = lastPlan?.attemptId ?: initialPreviousAttemptId,
                        readAttemptId = lastPlan?.readAttemptId,
                        uncertain = uncertain,
                        totalItems = totalItems,
                    ),
                )
            }
        }

        try {
            persist()
            for ((tripIndex, trip) in trips.withIndex()) {
                onProgress(SalidaTripProgress(sentBase + sent, totalItems, tripIndex + 1, trips.size))
                // Sin claim/plan confirmado del servidor no se escribe al ERP (fail-closed total).
                val claimResponse = runCatchingCancellable { api.claimDispatch(
                    movementId,
                    SalidaDispatchClaimRequest(itemIds = trip, previousAttemptId = previousAttemptId),
                ) }.getOrNull()
                if (claimResponse == null) {
                    // Sin respuesta no se sabe si el servidor reclamó: no se escribe ni se libera.
                    claimBlocked = true
                    definitiveOnly = false
                    failed += trip.size
                    if (message == null) {
                        message = "Sin respuesta del servidor al reclamar el envío; no se escribió al ERP."
                    }
                    break
                }
                if (!claimResponse.isSuccessful) {
                    val code = salidaErrorCode(
                        runCatching { claimResponse.errorBody()?.string() }.getOrNull(),
                    )
                    claimBlocked = true
                    if (claimResponse.code() == 409 && code == SALIDA_ERP_UNCERTAIN) {
                        // El servidor bloquea por incertidumbre: verificar, no reenviar a ciegas.
                        uncertain = true
                        definitiveOnly = false
                        failed += trip.size
                        if (message == null) message = "uncertain-verify-first"
                    } else if (claimResponse.code() == 409 && code == SALIDA_DISPATCH_IN_FLIGHT && sent == 0 && failed == 0) {
                        inFlight = true
                    } else {
                        failed += trip.size
                        if (message == null) {
                            message = when {
                                claimResponse.code() == 403 ->
                                    "Sin permiso para despachar esta salida; no se escribió al ERP."
                                code == SALIDA_DISPATCH_IN_FLIGHT ->
                                    "Otro envío de esta salida está en curso; no se escribió al ERP."
                                else ->
                                    "El servidor rechazó el reclamo del envío (${claimResponse.code()}); no se escribió al ERP."
                            }
                        }
                    }
                    break
                }
                val plan = claimResponse.body()
                if (plan == null || !salidaPlanValid(plan, movementId, date, trip)) {
                    // Plan inválido antes de enviar: no se escribe y su claim se libera tras
                    // registrar (releaseAfterRecordAttempt), no en el acto.
                    if (plan != null && plan.attemptId.isNotBlank()) {
                        releaseAfterRecordAttempt = plan.attemptId
                    }
                    claimBlocked = true
                    failed += trip.size
                    if (message == null) {
                        message = "El servidor devolvió un plan de envío inválido; no se escribió al ERP."
                    }
                    break
                }
                lastPlan = plan
                previousAttemptId = plan.attemptId
                persist()

                var stop = false
                for ((itemId, body) in plan.itemIds.zip(plan.payloadBodies)) {
                    writeInFlight = true
                    anyWriteAttempted = true
                    val result = audit.recordWrite(movementId, credentials.wsUrl, plan.attemptId) {
                        erpClient.postVerbatim(
                            credentials.wsUrl,
                            credentials.username,
                            credentials.password,
                            plan.endpoint.value,
                            body,
                        )
                    }
                    writeInFlight = false
                    when (result) {
                        is AeroWriteResult.Ok -> {
                            sent++
                            sentItemIds += itemId
                            owed = owed - itemId
                            persist()
                            onProgress(SalidaTripProgress(sentBase + sent, totalItems, tripIndex + 1, trips.size))
                        }
                        is AeroWriteResult.Failed -> {
                            failed++
                            if (message == null) message = result.message ?: "HTTP ${result.httpStatus}"
                            if (result.isUncertain) {
                                // Timeout, 5xx/408, ilegible o deadlock -913:
                                // incierto hasta verificar; no se sigue escribiendo.
                                // Los no intentados de la cadena son fallo cierto.
                                uncertain = true
                                definitiveOnly = false
                                uncertainItemIds += itemId
                                failedItemIds += owed.filter { it != itemId }
                                failed += owed.size - 1
                                stop = true
                                break
                            }
                            failedItemIds += itemId
                        }
                    }
                }
                if (stop) break
            }
        } catch (error: Throwable) {
            // Cancelación/timeout con escritura en vuelo: el ERP pudo escribir. Incertidumbre
            // persistida, claim sin liberar y estado recuperable por verificación, no por reenvío.
            if (writeInFlight) {
                uncertain = true
                definitiveOnly = false
            }
            withContext(NonCancellable) {
                persist()
                // Primero el veredicto atado al plan vigente (si hubo plan); sin plan no viajó
                // nada en este intento y no hay veredicto que registrar.
                if (lastPlan != null) {
                    val interruptedStatus =
                        if (sent > 0 || priorPartial) SalidaErpResultRequest.Status.partial
                        else SalidaErpResultRequest.Status.failed
                    recordStatus(
                        movementId,
                        interruptedStatus,
                        lastPlan!!.attemptId,
                        sentItemIds = sentItemIds,
                        failedItemIds = failedItemIds,
                        uncertainItemIds = if (uncertain) owed.filterNot { it in failedItemIds } else uncertainItemIds,
                    )
                }
                // Cancelación antes de cualquier escritura: release con attempt, después de
                // registrar. Con escritura en vuelo o ya enviada, el claim no se libera.
                if (sent == 0 && !uncertain && !anyWriteAttempted && lastPlan != null && owed.size == total) {
                    runCatchingCancellable {
                        api.releaseDispatch(movementId, SalidaDispatchReleaseRequest(lastPlan!!.attemptId))
                    }
                }
                releaseAfterRecordAttempt?.let { attempt ->
                    runCatchingCancellable {
                        api.releaseDispatch(movementId, SalidaDispatchReleaseRequest(attempt))
                    }
                }
            }
            throw error
        }

        if (inFlight) {
            persist()
            return SalidaErpOutcome.InFlight
        }

        persist()

        val attemptId = lastPlan?.attemptId
        val readAttemptId = lastPlan?.readAttemptId
        // La auto-lectura posterior también resuelve la incertidumbre en el
        // servidor: concilia el asiento o verifica su ausencia y libera el
        // claim sin esperar el TTL (caso #66 deadlock -913).
        val autoRead = if ((sent > 0 || uncertain) && lastPlan != null) {
            autoReadSalida(movementId, credentials, lastPlan!!)
        } else {
            AeroAutoReadOutcome.NotAttempted
        }
        val outcome = when {
            sent == total && failed == 0 ->
                SalidaErpOutcome.Complete(sent, autoRead = autoRead, attemptId = attemptId, readAttemptId = readAttemptId)
            sent > 0 -> SalidaErpOutcome.Partial(sent, failed, message, attemptId = attemptId, readAttemptId = readAttemptId, uncertain = uncertain, autoRead = autoRead)
            else -> SalidaErpOutcome.Failed(message, attemptId = attemptId, readAttemptId = readAttemptId, uncertain = uncertain, autoRead = autoRead)
        }
        val status = when {
            sent == total && failed == 0 -> SalidaErpResultRequest.Status.sent
            sent > 0 || priorPartial -> SalidaErpResultRequest.Status.partial
            else -> SalidaErpResultRequest.Status.failed
        }
        // Sin plan válido no viajó nada en este intento: no se registra veredicto (el servidor
        // lo rechazaría sin attempt vigente y un `failed` ajeno pisaría el estado real). Con
        // plan, el veredicto va atado a su attempt y antes de cualquier release.
        val refusal = lastPlan?.let {
            recordStatus(
                movementId,
                status,
                it.attemptId,
                sentItemIds = sentItemIds,
                failedItemIds = failedItemIds,
                uncertainItemIds = uncertainItemIds,
            )
        }
        // Release solo si nada se envió, no hubo incertidumbre y todo fallo fue definitivo;
        // el claim de un plan inválido se libera acá, ya registrado el veredicto anterior.
        if (sent == 0 && failed > 0 && definitiveOnly && !uncertain && !claimBlocked && lastPlan != null) {
            runCatchingCancellable {
                api.releaseDispatch(movementId, SalidaDispatchReleaseRequest(lastPlan!!.attemptId))
            }
        }
        releaseAfterRecordAttempt?.let { attempt ->
            runCatchingCancellable {
                api.releaseDispatch(movementId, SalidaDispatchReleaseRequest(attempt))
            }
        }
        return outcome.withVerdictRefusal(refusal)
    }

    /** El plan se valida entero antes de la primera escritura del viaje. */
    private fun salidaPlanValid(
        plan: SalidaDispatchClaim,
        movementId: Int,
        date: String,
        trip: List<Int>,
    ): Boolean =
        plan.movementId == movementId &&
            plan.attemptId.isNotBlank() &&
            plan.readAttemptId.isNotBlank() &&
            plan.date == date &&
            aeroEndpointAllowed(plan.endpoint.value, "saidasitem") &&
            aeroEndpointAllowed(plan.readEndpoint.value, "movimentoitem?_method=PATCH") &&
            aeroServerBodyAllowed(plan.readBody) &&
            plan.itemIds.toSet() == trip.toSet() &&
            plan.itemIds.size == trip.size &&
            plan.claimedItemIds.containsAll(trip) &&
            plan.payloadBodies.size == trip.size &&
            plan.payloadBodies.all { aeroServerBodyAllowed(it) }

    /**
     * Auto-lectura lado S con el read-attempt del plan: el raw del ERP viaja crudo a
     * from-read-attempt. No cambia el veredicto de escritura; viaja en el outcome.
     */
    private suspend fun autoReadSalida(
        movementId: Int,
        credentials: AeroSettings,
        plan: SalidaDispatchClaim,
    ): AeroAutoReadOutcome {
        val attempt = AeroAuditAttempt(
            AeroAudit.Event.SYNC,
            aeroEndpoint(credentials.wsUrl, plan.readEndpoint.value),
        )
        audit.mirror.log(attempt.requested(detail = "movement=$movementId · readAttempt=${plan.readAttemptId}"))
        val start = System.nanoTime()
        val read = erpClient.readVerbatim(
            credentials.wsUrl,
            credentials.username,
            credentials.password,
            plan.readEndpoint.value,
            plan.readBody,
        )
        val outcome = when (read) {
            is AeroRawMovementsResult.Failed -> AeroAutoReadOutcome.Failed(read.failure)
            is AeroRawMovementsResult.Ok -> when (val saved = audit.mirror.saveRawMovements(plan.readAttemptId, read.raw)) {
                is AeroSnapshotSave.Saved -> AeroAutoReadOutcome.Done(saved.counts)
                is AeroSnapshotSave.Refused -> AeroAutoReadOutcome.Failed(
                    AeroFailure(AeroFailureCode.SNAPSHOT_REFUSED, serverStatus = saved.status, serverCode = saved.code),
                )
                AeroSnapshotSave.Unreachable -> AeroAutoReadOutcome.Failed(
                    AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE),
                )
            }
        }
        val failure = (outcome as? AeroAutoReadOutcome.Failed)?.failure
        audit.mirror.log(
            attempt.result(
                detail = "movement=$movementId · readAttempt=${plan.readAttemptId}",
                httpStatus = failure?.serverStatus,
                durationMs = (System.nanoTime() - start) / 1_000_000L,
                error = failure?.code?.auditCode,
            ),
        )
        return outcome
    }

    /**
     * Rearma la cola desde los itemIds del movimiento cuando no hay nada guardado.
     *
     * Solo para un movimiento que el servidor tiene en fallo: rearmar uno conciliado o parcial
     * inventaría un segundo envío de algo que el ERP ya recibió. Con allowSent, solo los items que
     * la conciliación no matcheó.
     */
    private fun rebuild(
        movement: SalidaCreateResponseMovement?,
        allowSent: Boolean = false,
    ): SalidaOutbox? {
        if (movement == null) return null
        val erpStatus = movement.erp?.status
        val existingUncertain = outbox.loadFor(movement.id)?.uncertain == true ||
            movement.erpUncertainItemIds.isNotEmpty()
        if (erpStatus != null && erpStatus != SalidaMovementErp.Status.failed &&
            !(allowSent && erpStatus == SalidaMovementErp.Status.sent) &&
            !(allowSent && existingUncertain && erpStatus == SalidaMovementErp.Status.partial)
        ) return null
        if (erpStatus == null && allowSent && !existingUncertain && outbox.loadFor(movement.id) == null) {
            // Sin veredicto ni cola incierta no hay nada verificado que reenviar.
            return null
        }
        val itemIds = movement.items
            .filter { !allowSent || it.id !in movement.reconciliation.matchedItemIds }
            .filter { allowSent || it.id !in movement.erpBlockedItemIds }
            .map { it.id }
        if (itemIds.isEmpty()) return null
        val existing = outbox.loadFor(movement.id)
        val rebuilt = SalidaOutbox(
            movement.id, movement.movementDate, itemIds,
            attemptId = existing?.attemptId,
            readAttemptId = existing?.readAttemptId,
            uncertain = existing?.uncertain == true && !allowSent,
            totalItems = existing?.totalItems?.takeIf { it > 0 } ?: itemIds.size,
        )
        outbox.save(rebuilt)
        return rebuilt
    }

    /**
     * Los días del histórico, cada uno con sus movimientos y su total.
     *
     * Aplanarlos acá perdía la fecha y el total del día, que es justo lo que la pantalla necesita para mostrar
     * hoy, las cinco fechas anteriores y el resto: el contrato ya manda los días agrupados y el repositorio los
     * devuelve como llegan.
     */
    open suspend fun history(): List<SalidaHistoryResponseDaysInner> = withContext(Dispatchers.IO) {
        api.history().body()?.days ?: emptyList()
    }

    /**
     * Las fotos del movimiento, o null cuando el servidor no puede contestar.
     *
     * Una lista vacía es un movimiento sin evidencia; null es una lectura que falló, y la pantalla las distingue
     * porque no es lo mismo «no hay fotos» que «no se pudieron leer».
     */
    suspend fun photos(movementId: Int): List<com.trindade.app.contract.models.PhotosResponsePhotosInner>? =
        withContext(Dispatchers.IO) {
            val response = runCatchingCancellable { api.photos(movementId) }.getOrNull() ?: return@withContext null
            if (!response.isSuccessful) return@withContext null
            response.body()?.photos
        }

    /** Sube una foto ya comprimida a JPEG; el tipo declarado tiene que coincidir con los bytes. */
    suspend fun attachPhoto(movementId: Int, jpeg: ByteArray): SalidaPhotoOutcome = withContext(Dispatchers.IO) {
        val part = MultipartBody.Part.createFormData(
            name = "file",
            filename = "photo.jpg",
            body = jpeg.toRequestBody("image/jpeg".toMediaType()),
        )
        val response = runCatchingCancellable { api.uploadPhoto(movementId, part) }.getOrNull()
            ?: return@withContext SalidaPhotoOutcome.Failed
        if (response.isSuccessful) return@withContext SalidaPhotoOutcome.Saved
        val code = runCatching { org.json.JSONObject(response.errorBody()?.string().orEmpty()).optString("code") }.getOrNull()
        if (response.code() == 409 && code == "SALIDA_PHOTO_LIMIT") SalidaPhotoOutcome.Limit
        else SalidaPhotoOutcome.Failed
    }

    /** Solo una ruta construida por id hacia el backend propio recibe el cliente autenticado. */
    suspend fun photoBytes(photoId: Int): ByteArray? = withContext(Dispatchers.IO) {
        if (photoId <= 0) return@withContext null
        val client = photoClient ?: return@withContext null
        val base = BuildConfig.API_BASE_URL.toHttpUrlOrNull() ?: return@withContext null
        val normalized = base.newBuilder().encodedPath(base.encodedPath.trimEnd('/') + "/")
            .query(null).fragment(null).build()
        val url = normalized.resolve("api/salida/photos/$photoId") ?: return@withContext null
        // La misma cota cubre descargas y decodificaciones, también en reintentos sin redirecciones.
        val noRedirects = client.newBuilder().followRedirects(false).followSslRedirects(false).build()
        salidaThumbnailSemaphore.withPermit {
            runCatching {
                val request = Request.Builder().url(url).build()
                noRedirects.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use null
                    val body = response.body ?: return@use null
                    val maxBytes = 5L * 1024 * 1024
                    if (body.contentLength() > maxBytes) return@use null
                    val source = body.source()
                    val buffer = Buffer()
                    var total = 0L
                    while (true) {
                        val read = source.read(buffer, minOf(8192L, maxBytes + 1 - total))
                        if (read == -1L) break
                        total += read
                        if (total > maxBytes) return@use null
                    }
                    buffer.readByteArray()
                }
            }.getOrNull()
        }
    }

    /**
     * Retira un movimiento que el ERP todavía no confirmó.
     *
     * El servidor manda: el dueño o el Administrador, y sólo mientras el veredicto sea nulo, `pending` o `failed`.
     * Un 409 trae la frase que explica por qué no se puede, y esa frase es la que la ventana muestra.
     */
    open suspend fun deleteMovement(
        movementId: Int,
        override: ErpLockOverride? = null,
    ): SalidaDeleteOutcome = withContext(Dispatchers.IO) {
        val response = runCatchingCancellable {
            api.deleteMovement(movementId, override?.headerValue, override?.reasonHeader)
        }.getOrNull()
            ?: return@withContext SalidaDeleteOutcome.Failed("unreachable")
        if (response.isSuccessful) {
            outbox.clearFor(movementId)
            return@withContext SalidaDeleteOutcome.Deleted
        }
        val body = runCatching { response.errorBody()?.string() }.getOrNull()
        salidaDeleteFailure(response.code(), body)?.let { return@withContext it }
        val message = body?.let { raw ->
            runCatching {
                org.json.JSONObject(raw).optString("error").takeIf { it.isNotBlank() }
            }.getOrNull()
        } ?: "delete-failed"
        SalidaDeleteOutcome.Failed(message)
    }

    /** Borra una foto del movimiento. */
    suspend fun deletePhoto(photoId: Int): Boolean = withContext(Dispatchers.IO) {
        val response = runCatchingCancellable { api.deletePhoto(photoId) }.getOrNull() ?: return@withContext false
        response.isSuccessful
    }

    open suspend fun day(date: String): List<SalidaCreateResponseMovement> = withContext(Dispatchers.IO) {
        api.day(date).body()?.movements ?: emptyList()
    }

    private suspend fun finish(
        movement: SalidaCreateResponseMovement,
        outcome: SalidaErpOutcome,
    ): SalidaErpOutcome = recordVerdict(movement.id, outcome)

    /** Escribe en Trindade el veredicto del viaje: es lo que el histórico muestra como estado del documento. */
    private suspend fun recordVerdict(movementId: Int, outcome: SalidaErpOutcome): SalidaErpOutcome {
        val status = when (outcome) {
            is SalidaErpOutcome.Complete -> SalidaErpResultRequest.Status.sent
            is SalidaErpOutcome.Partial -> SalidaErpResultRequest.Status.partial
            is SalidaErpOutcome.Failed -> SalidaErpResultRequest.Status.failed
            else -> return outcome
        }
        val attemptId = when (outcome) {
            is SalidaErpOutcome.Complete -> outcome.attemptId
            is SalidaErpOutcome.Partial -> outcome.attemptId
            is SalidaErpOutcome.Failed -> outcome.attemptId
            else -> null
        }
        return outcome.withVerdictRefusal(recordStatus(movementId, status, attemptId))
    }

    /**
     * Escribe el veredicto y contesta si Trindade lo rechazó por ser de otro día.
     *
     * El servidor guarda el veredicto y la auditoría del viaje: es lo que el histórico muestra como estado. La
     * negativa por fecha no es un fallo de registro que se pueda reintentar -- el movimiento no es del día de planta
     * -- y por eso vuelve al llamador en vez de quedarse en un `runCatching`: el operario lee que no se registró.
     * Un `5xx`, una caída de red u otro `409` se nombran como registro fallido: el ERP pudo aceptar y Trindade no guardarlo.
     */
    private suspend fun recordStatus(
        movementId: Int,
        status: SalidaErpResultRequest.Status,
        attemptId: String?,
        sentItemIds: List<Int> = emptyList(),
        failedItemIds: List<Int> = emptyList(),
        uncertainItemIds: List<Int> = emptyList(),
    ): SalidaErpVerdictRefusal? {
        // Sin attempt del plan el servidor rechaza el veredicto: ni se intenta fabricarlo.
        if (attemptId.isNullOrBlank()) return SalidaErpVerdictRefusal.RECORD_FAILED
        val hasLists = sentItemIds.isNotEmpty() || failedItemIds.isNotEmpty() || uncertainItemIds.isNotEmpty()
        val response = runCatchingCancellable {
            api.recordErpResult(
                movementId,
                SalidaErpResultRequest(
                    status = status,
                    attemptId = attemptId,
                    sentItemIds = if (hasLists) sentItemIds else null,
                    failedItemIds = if (hasLists) failedItemIds else null,
                    uncertainItemIds = if (hasLists) uncertainItemIds else null,
                ),
            )
        }
            .getOrNull() ?: return SalidaErpVerdictRefusal.RECORD_FAILED
        if (response.isSuccessful) return null
        val code = salidaErrorCode(runCatching { response.errorBody()?.string() }.getOrNull())
        // Se mira el código y no la frase: el código sobrevive a un mensaje traducido o reformulado.
        return if (response.code() == 409 && code == SALIDA_OUTSIDE_TODAY) {
            SalidaErpVerdictRefusal.OUTSIDE_TODAY
        } else {
            SalidaErpVerdictRefusal.RECORD_FAILED
        }
    }

    private suspend fun credentials(): AeroSettings? {
        val current = settings.load()
        val pinned = current.normalizedWsUrl ?: return null
        return if (current.ready) current.copy(wsUrl = pinned) else null
    }
}

/** La auditoría de la baja, con el mismo nombre de evento que la web. */
@Singleton
class SalidaAudit @Inject constructor(val mirror: AeroMirrorPort) {
    suspend fun recordWrite(
        movementId: Int,
        wsUrl: String,
        serverAttemptId: String? = null,
        write: suspend () -> AeroWriteResult,
    ): AeroWriteResult {
        val attempt = AeroAuditAttempt(AeroAudit.Event.SALIDA_SYNC, aeroEndpoint(wsUrl, "saidasitem"))
        val detail = if (serverAttemptId == null) "movement=$movementId" else "movement=$movementId attempt=$serverAttemptId"
        mirror.log(attempt.requested(detail = detail))
        val start = System.nanoTime()
        val result = write()
        val failure = result as? AeroWriteResult.Failed
        mirror.log(attempt.result(
            detail = detail,
            httpStatus = failure?.httpStatus,
            durationMs = (System.nanoTime() - start) / 1_000_000L,
            error = failure?.let { it.code?.auditCode ?: "erp_write_failed" },
        ))
        return result
    }
}
