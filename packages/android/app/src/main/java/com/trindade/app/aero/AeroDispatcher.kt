package com.trindade.app.aero

import com.trindade.app.contract.models.AeroDispatchClaimed
import com.trindade.app.massas.DispatchClaim
import com.trindade.app.network.AeroMovementsSaved
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement

/**
 * The trips to the plant, in the order they have to happen (Fase 2).
 *
 * This client declares intention and executes server plans verbatim:
 * - Masas: `launchGroups` -> claim -> `payloadBodies` to `entradasitem`, then the plan's
 *   read-attempt (`readBody`) and the raw ERP answer back to Trindade.
 * - Mirror read: `date`+`sides` -> read-attempt -> `payloadBodies` to `movimentoitem`, then the
 *   raw answer(s) back. A transformed snapshot is never posted.
 *
 * Fail-safe minimum: without a granted, valid plan nothing is written to the ERP -- claim timeout,
 * 403/409/5xx or an unknown/invalid plan all stop the write. A claim is released only when the ERP
 * provably wrote nothing (definitive refusal, or cancellation before sending), always with its
 * attemptId; after a timeout or any write uncertainty the claim is left to expire.
 *
 * Nothing in this file touches Android, OkHttp or the database: the ports are the two sides and the
 * real implementations are the thin adapters that wrap the clients.
 */
interface AeroErpPort {
    /** One server-built body, verbatim, to the endpoint the server declared. */
    suspend fun postVerbatim(settings: AeroSettings, endpoint: String, body: String): AeroWriteResult

    /** The server-built read body, verbatim; the raw envelope is kept for the server to ingest. */
    suspend fun readVerbatim(settings: AeroSettings, endpoint: String, body: String): AeroRawMovementsResult
}

/** A read-attempt as the mirror port answers it: the plan, a refusal, or no answer at all. */
sealed interface AeroReadAttemptOutcome {
    data class Granted(
        val attemptId: String,
        val endpoint: String,
        val payloadBodies: List<String>,
        val date: String,
        val sides: List<String>,
    ) : AeroReadAttemptOutcome

    data class Refused(val status: Int, val code: String?) : AeroReadAttemptOutcome

    data object Unreachable : AeroReadAttemptOutcome
}

interface AeroMirrorPort {
    /** Asks Trindade for a read-attempt: server-built read payloads bound to caller/date/sides. */
    suspend fun issueReadAttempt(date: String, sides: List<String>): AeroReadAttemptOutcome =
        AeroReadAttemptOutcome.Unreachable

    /** Ingests the raw ERP answer of a read-attempt; the server parses, counts and hashes it. */
    suspend fun saveRawMovements(attemptId: String, rawResult: JsonElement): AeroSnapshotSave =
        AeroSnapshotSave.Unreachable

    /** Reports one integration event to the shared audit log. Never throws. */
    suspend fun log(request: com.trindade.app.network.AeroAuditLogRequest)

    /** Retries the lines the device kept when the audit endpoint was unreachable. */
    suspend fun flushAudit() {}
}

/** What the backend did with a raw read. Three outcomes, three different answers. */
sealed interface AeroSnapshotSave {
    data class Saved(val counts: AeroMovementsSaved) : AeroSnapshotSave

    /** The backend answered no: [code] is its own name for the reason, when it sent one. */
    data class Refused(val status: Int, val code: String?) : AeroSnapshotSave

    /** Nothing came back: the request never reached the backend or its answer never arrived. */
    data object Unreachable : AeroSnapshotSave
}

/** The auto-read that follows a write: done with the server's counts, failed, or never attempted. */
sealed interface AeroAutoReadOutcome {
    data class Done(val counts: AeroMovementsSaved) : AeroAutoReadOutcome
    data class Failed(val failure: AeroFailure) : AeroAutoReadOutcome
    data object NotAttempted : AeroAutoReadOutcome
}

/**
 * One launch on its way to the ERP, as intention.
 *
 * Product/operator/date are only the grouping key (same product/date/owner = one server payload);
 * the payload itself is built by the server from the local row. Nothing here is sent to the ERP.
 */
data class AeroDispatchRequest(
    val launchId: Int,
    val productCode: String,
    val productName: String,
    val units: Double,
    val date: String,
    val operatorName: String? = null,
    val ownerUserId: Int? = null,
)

/** What a day's synchronization produced. */
sealed interface AeroSyncOutcome {
    data class Synced(val saved: AeroMovementsSaved) : AeroSyncOutcome
    data class Failed(val failure: AeroFailure) : AeroSyncOutcome
}

/** One batch: the outcome per launch, the auto-read, and the attempts the queue must remember. */
data class AeroBatchDispatchOutcome(
    val results: Map<Int, AeroDispatchOutcome>,
    val autoRead: AeroAutoReadOutcome = AeroAutoReadOutcome.NotAttempted,
    val attemptIds: List<String> = emptyList(),
    val readAttemptIds: List<String> = emptyList(),
) {
    val sentLaunchIds: List<Int>
        get() = results.filterValues { it is AeroDispatchOutcome.Sent }.keys.toList()
}

/**
 * El reclamo del despacho, visto desde el viaje.
 *
 * Vive acá y no en cada llamador porque el lote, el drenaje de la cola y el botón de una fila tienen
 * que reclamar los tres con el mismo plan. La implementación por defecto concede un plan sintético
 * para fakes; la app usa el repositorio contra el backend real.
 */
interface AeroDispatchClaimPort {
    suspend fun claim(
        launchGroups: List<List<Int>>,
        previousAttemptId: String?,
        date: String,
    ): DispatchClaim

    suspend fun release(launchIds: List<Int>, attemptId: String) {}

    companion object {
        /** Plan sintético para tests/fakes: un cuerpo por grupo, sin autoridad sobre el ERP real. */
        val AlwaysClaimed: AeroDispatchClaimPort = object : AeroDispatchClaimPort {
            private var counter = 0

            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): DispatchClaim {
                counter += 1
                val ids = launchGroups.flatten()
                return DispatchClaim.Granted(
                    AeroDispatchClaimed(
                        attemptId = "always-claimed-$counter",
                        claimed = ids,
                        renewed = emptyList(),
                        expiresAt = "",
                        endpoint = AeroDispatchClaimed.Endpoint.entradasitem,
                        payloadBodies = launchGroups.map { group ->
                            """{"launchIds":[${group.joinToString(",")}]}"""
                        },
                        date = date,
                        readAttemptId = "always-read-$counter",
                        readEndpoint = AeroDispatchClaimed.ReadEndpoint.movimentoitemQuestion_Mark_methodEqualPATCH,
                        readBody = """{"_method":"PATCH","ENTSAI":"E"}""",
                        readExpiresAt = "",
                    ),
                )
            }
        }
    }
}

/** Grupos de intención: mismo producto, fecha y dueño = un payload del servidor. Orden estable. */
fun aeroLaunchGroups(requests: List<AeroDispatchRequest>): List<List<AeroDispatchRequest>> {
    val groups = LinkedHashMap<String, MutableList<AeroDispatchRequest>>()
    for (request in requests) {
        val owner = request.ownerUserId?.let { "id:$it" }
            ?: "name:${request.operatorName?.trim()?.uppercase().orEmpty()}"
        val key = "${request.date}|${request.productCode.trim().uppercase()}|$owner"
        groups.getOrPut(key) { mutableListOf() } += request
    }
    return groups.values.map { it.toList() }
}

/** Viajes de hasta 8 grupos y 64 lanzamientos, que es lo que el claim acepta. */
fun aeroLaunchTrips(
    groups: List<List<AeroDispatchRequest>>,
): List<List<List<AeroDispatchRequest>>> {
    val trips = mutableListOf<List<List<AeroDispatchRequest>>>()
    var current = mutableListOf<List<AeroDispatchRequest>>()
    var currentIds = 0
    for (group in groups) {
        if (current.isNotEmpty() && (current.size >= 8 || currentIds + group.size > 64)) {
            trips += current
            current = mutableListOf()
            currentIds = 0
        }
        current += group
        currentIds += group.size
    }
    if (current.isNotEmpty()) trips += current
    return trips
}

class AeroDispatcher(
    private val erp: AeroErpPort,
    private val mirror: AeroMirrorPort,
    private val reachability: AeroReachabilityPort,
    private val claims: AeroDispatchClaimPort = AeroDispatchClaimPort.AlwaysClaimed,
) {

    /** Sends one stored launch; a batch of one group through the same plan path. */
    suspend fun dispatch(
        settings: AeroSettings,
        request: AeroDispatchRequest,
    ): AeroDispatchOutcome = dispatchBatch(settings, listOf(request)).results.getValue(request.launchId)

    /**
     * Sends a batch of stored launches, grouped and claimed trip by trip.
     *
     * The launches already exist locally. Each trip claims its groups (presenting the previous
     * trip's attemptId), validates the plan, writes the bodies verbatim and, if anything was sent,
     * auto-reads the day with the last plan's read-attempt. A failure never undoes a local record.
     */
    suspend fun dispatchBatch(
        settings: AeroSettings,
        requests: List<AeroDispatchRequest>,
        onGroupSettled: (sentIds: List<Int>, refusedIds: List<Int>) -> Unit = { _, _ -> },
    ): AeroBatchDispatchOutcome {
        if (requests.isEmpty()) return AeroBatchDispatchOutcome(emptyMap())
        val date = requests.first().date
        val normalized = settings.normalizedWsUrl
        val configured = normalized != null && settings.ready
        val destination = if (configured) aeroEndpoint(normalized!!, "entradasitem") else UNCONFIGURED
        val startedAt = System.currentTimeMillis()
        val attempt = AeroAuditAttempt(
            event = AeroAudit.Event.DISPATCH,
            destinationUrl = destination,
            launchId = requests.first().launchId,
        )
        val requestedDetail = "launches=${requests.joinToString(",") { "#${it.launchId}" }}"
        mirror.log(attempt.requested(requestedDetail))

        suspend fun finish(
            results: Map<Int, AeroDispatchOutcome>,
            autoRead: AeroAutoReadOutcome,
            attemptIds: List<String>,
            readAttemptIds: List<String>,
            error: String?,
            httpStatus: Int? = null,
        ): AeroBatchDispatchOutcome {
            val sent = results.values.count { it is AeroDispatchOutcome.Sent }
            mirrorLogResult(
                attempt,
                detail = "$requestedDetail · sent=$sent/${requests.size}" +
                    attemptIds.lastOrNull()?.let { " · attempt=$it" }.orEmpty(),
                httpStatus = httpStatus,
                durationMs = System.currentTimeMillis() - startedAt,
                error = error,
            )
            return AeroBatchDispatchOutcome(results, autoRead, attemptIds, readAttemptIds)
        }

        if (!configured) {
            val failure = AeroFailure.notConfigured
            return finish(
                requests.associate { it.launchId to AeroDispatchOutcome.Failed(failure) },
                AeroAutoReadOutcome.NotAttempted,
                emptyList(),
                emptyList(),
                ERROR_NOT_CONFIGURED,
            )
        }

        val preflight = reachability.diagnose(normalized).failure()
        if (preflight != null) {
            return finish(
                requests.associate { it.launchId to AeroDispatchOutcome.Failed(preflight) },
                AeroAutoReadOutcome.NotAttempted,
                emptyList(),
                emptyList(),
                preflight.code.auditCode,
            )
        }

        val results = mutableMapOf<Int, AeroDispatchOutcome>()
        val attemptIds = mutableListOf<String>()
        val readAttemptIds = mutableListOf<String>()
        var previousAttemptId: String? = null
        var lastPlan: AeroDispatchClaimed? = null
        var stopBatch = false
        var lastHttpStatus: Int? = null

        for (trip in aeroLaunchTrips(aeroLaunchGroups(requests))) {
            val tripRequests = trip.flatten()
            if (stopBatch) {
                tripRequests.forEach {
                    results[it.launchId] = AeroDispatchOutcome.Failed(
                        AeroFailure(AeroFailureCode.NO_ANSWER, "not-attempted"),
                        attemptId = previousAttemptId,
                    )
                }
                continue
            }
            val launchGroups = trip.map { group -> group.map { it.launchId } }
            val claim = withContext(AeroAttemptInCourse(attempt.attemptId)) {
                claims.claim(launchGroups, previousAttemptId, date)
            }
            when (claim) {
                is DispatchClaim.AlreadySent, is DispatchClaim.Uncertain, is DispatchClaim.InFlight, is DispatchClaim.NotOwner -> {
                    val detail = when (claim) {
                        is DispatchClaim.AlreadySent -> "already-sent"
                        is DispatchClaim.Uncertain -> "uncertain"
                        is DispatchClaim.InFlight -> "in-flight"
                        else -> "not-owner"
                    }
                    val failure = AeroFailure(AeroFailureCode.DISPATCH_REFUSED, detail)
                    tripRequests.forEach {
                        results[it.launchId] = AeroDispatchOutcome.Failed(
                            failure,
                            uncertain = claim is DispatchClaim.Uncertain,
                        )
                    }
                    // Grupos disjuntos pueden reclamar por su cuenta; la cadena anterior ya no manda.
                    previousAttemptId = null
                    continue
                }
                is DispatchClaim.Unknown -> {
                    // Sin plan no hay escritura, y sin respuesta del backend no se sigue reclamando.
                    val failure = AeroFailure(
                        AeroFailureCode.NO_ANSWER,
                        detail = "claim-unknown",
                        serverStatus = claim.status,
                    )
                    tripRequests.forEach { results[it.launchId] = AeroDispatchOutcome.Failed(failure) }
                    stopBatch = true
                    continue
                }
                is DispatchClaim.Granted -> Unit
            }

            val plan = claim.plan
            attemptIds += plan.attemptId
            readAttemptIds += plan.readAttemptId
            previousAttemptId = plan.attemptId
            lastPlan = plan

            if (!planIsValid(plan, trip, date)) {
                // Plan inválido antes de enviar: cancelación previa, se libera con su attempt.
                if (plan.attemptId.isNotBlank()) {
                    claims.release(tripRequests.map { it.launchId }, plan.attemptId)
                }
                val failure = AeroFailure(AeroFailureCode.NO_ANSWER, "invalid-plan")
                tripRequests.forEach {
                    results[it.launchId] = AeroDispatchOutcome.Failed(
                        failure,
                        attemptId = plan.attemptId,
                        readAttemptId = plan.readAttemptId,
                    )
                }
                stopBatch = true
                continue
            }

            val definitiveRefusals = mutableListOf<Int>()
            var tripUncertain = false
            for ((group, body) in trip.zip(plan.payloadBodies)) {
                if (stopBatch) {
                    group.forEach {
                        results[it.launchId] = AeroDispatchOutcome.Failed(
                            AeroFailure(AeroFailureCode.NO_ANSWER, "not-attempted"),
                            attemptId = plan.attemptId,
                            readAttemptId = plan.readAttemptId,
                        )
                    }
                    continue
                }
                val result = erp.postVerbatim(settings, plan.endpoint.value, body)
                when (result) {
                    is AeroWriteResult.Ok -> {
                        group.forEach {
                            results[it.launchId] = AeroDispatchOutcome.Sent(
                                attemptId = plan.attemptId,
                                readAttemptId = plan.readAttemptId,
                            )
                        }
                        // Liquidación incremental: un timeout a mitad de lote no resucita lo ya enviado.
                        onGroupSettled(group.map { it.launchId }, emptyList())
                    }
                    is AeroWriteResult.Failed -> {
                        lastHttpStatus = result.httpStatus ?: lastHttpStatus
                        // 5xx/408, respuesta ilegible y deadlock -913 también
                        // son inciertos: el status HTTP ya no prueba que no grabó.
                        val writeUncertain = result.isUncertain
                        if (writeUncertain) tripUncertain = true
                        group.forEach {
                            results[it.launchId] = AeroDispatchOutcome.Failed(
                                result.failure,
                                attemptId = plan.attemptId,
                                readAttemptId = plan.readAttemptId,
                                uncertain = writeUncertain,
                            )
                        }
                        if (!writeUncertain) {
                            // Rechazo cierto: liberable, y el lote sigue con el resto.
                            definitiveRefusals += group.map { it.launchId }
                            if (result.failure.code == AeroFailureCode.DISPATCH_REFUSED) {
                                onGroupSettled(emptyList(), group.map { it.launchId })
                            }
                        } else {
                            // Incertidumbre de escritura: no se libera y no se sigue escribiendo.
                            stopBatch = true
                        }
                    }
                }
            }
            // Con incertidumbre en el viaje no se libera claim alguno de ese viaje.
            if (definitiveRefusals.isNotEmpty() && !tripUncertain) {
                claims.release(definitiveRefusals, plan.attemptId)
            }
        }

        val anySent = results.values.any { it is AeroDispatchOutcome.Sent }
        val anyUncertain = results.values.any {
            it is AeroDispatchOutcome.Failed && it.uncertain && it.attemptId != null
        }
        // La auto-lectura posterior también resuelve la incertidumbre en el
        // servidor (concilia o verifica ausente y libera el claim).
        val autoRead = if ((anySent || anyUncertain) && lastPlan != null) {
            autoRead(settings, lastPlan)
        } else {
            AeroAutoReadOutcome.NotAttempted
        }
        if (autoRead is AeroAutoReadOutcome.Done || autoRead is AeroAutoReadOutcome.Failed) {
            // El veredicto de escritura no cambia por la lectura; el resultado lleva su desenlace.
            val sentIds = results.filterValues { it is AeroDispatchOutcome.Sent }.keys
            sentIds.forEach { id ->
                val sent = results.getValue(id) as AeroDispatchOutcome.Sent
                results[id] = sent.copy(autoRead = autoRead)
            }
        }

        val firstFailure = results.values.filterIsInstance<AeroDispatchOutcome.Failed>().firstOrNull()
        return finish(
            results,
            autoRead,
            attemptIds,
            readAttemptIds,
            error = firstFailure?.failure?.code?.auditCode,
            httpStatus = lastHttpStatus ?: if (anySent) 200 else null,
        )
    }

    /** El plan se ejecuta solo si nombra exactamente este viaje, este endpoint y cuerpos válidos. */
    private fun planIsValid(
        plan: AeroDispatchClaimed,
        trip: List<List<AeroDispatchRequest>>,
        date: String,
    ): Boolean {
        val tripIds = trip.flatten().map { it.launchId }
        return plan.attemptId.isNotBlank() &&
            aeroEndpointAllowed(plan.endpoint.value, "entradasitem") &&
            plan.payloadBodies.size == trip.size &&
            plan.payloadBodies.all { aeroServerBodyAllowed(it) } &&
            plan.date == date &&
            plan.claimed.toSet() == tripIds.toSet() &&
            plan.readAttemptId.isNotBlank() &&
            aeroEndpointAllowed(plan.readEndpoint.value, "movimentoitem?_method=PATCH") &&
            aeroServerBodyAllowed(plan.readBody)
    }

    /** Auto-lectura con el read-attempt del plan: cuerpo verbatim y respuesta cruda al servidor. */
    private suspend fun autoRead(
        settings: AeroSettings,
        plan: AeroDispatchClaimed,
    ): AeroAutoReadOutcome {
        val startedAt = System.currentTimeMillis()
        val destination = settings.normalizedWsUrl?.let { aeroEndpoint(it, plan.readEndpoint.value) }
            ?: UNCONFIGURED
        mirror.log(
            AeroAudit.request(
                event = AeroAudit.Event.SYNC,
                destinationUrl = destination,
                phase = "requested",
                detail = "date=${plan.date} · auto-read",
                attemptId = plan.readAttemptId,
            ),
        )
        val read = erp.readVerbatim(settings, plan.readEndpoint.value, plan.readBody)
        val outcome = when (read) {
            is AeroRawMovementsResult.Failed -> AeroAutoReadOutcome.Failed(read.failure)
            is AeroRawMovementsResult.Ok -> when (val save = mirror.saveRawMovements(plan.readAttemptId, read.raw)) {
                is AeroSnapshotSave.Saved -> AeroAutoReadOutcome.Done(save.counts)
                is AeroSnapshotSave.Refused -> AeroAutoReadOutcome.Failed(snapshotFailure(save))
                AeroSnapshotSave.Unreachable -> AeroAutoReadOutcome.Failed(
                    AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE),
                )
            }
        }
        val counts = (outcome as? AeroAutoReadOutcome.Done)?.counts
        mirror.log(
            AeroAudit.request(
                event = AeroAudit.Event.SYNC,
                destinationUrl = destination,
                phase = "result",
                httpStatus = when (read) {
                    is AeroRawMovementsResult.Ok -> 200
                    is AeroRawMovementsResult.Failed -> read.httpStatus
                },
                durationMs = System.currentTimeMillis() - startedAt,
                detail = "date=${plan.date} · auto-read · saved=${counts?.saved ?: 0} · skipped=${counts?.skipped ?: 0}",
                error = (outcome as? AeroAutoReadOutcome.Failed)?.failure?.code?.auditCode,
                attemptId = plan.readAttemptId,
            ),
        )
        return outcome
    }

    /**
     * Reads the plant's day through a server read-attempt and ingests the raw answer.
     *
     * `includeExits` asks for both sides (`E`+`S`, two server bodies, raw array back); every other
     * screen keeps the entries-only read. Verifying one exit passes `sides = listOf("S")`: discarded
     * entries must not block proving that exit absent. Without a granted read-attempt the ERP is not
     * read at all: a reading nobody can ingest would only pretend to refresh the mirror.
     */
    suspend fun syncDay(
        settings: AeroSettings,
        date: String,
        includeExits: Boolean = false,
        sides: List<String>? = null,
    ): AeroSyncOutcome {
        val sides = sides ?: if (includeExits) listOf("E", "S") else listOf("E")
        val normalized = settings.normalizedWsUrl
        val configured = normalized != null && settings.ready
        val destination = if (configured) aeroMovementsUrl(normalized!!) else UNCONFIGURED
        val startedAt = System.currentTimeMillis()
        val attempt = AeroAuditAttempt(event = AeroAudit.Event.SYNC, destinationUrl = destination)
        val requestedDetail = "date=$date · sides=${sides.joinToString(",")}"
        mirror.log(attempt.requested(requestedDetail))

        suspend fun failed(failure: AeroFailure, httpStatus: Int? = null, error: String? = failure.code.auditCode) =
            AeroSyncOutcome.Failed(failure).also {
                mirrorLogResult(
                    attempt,
                    detail = requestedDetail,
                    httpStatus = httpStatus,
                    durationMs = System.currentTimeMillis() - startedAt,
                    error = error,
                )
            }

        if (!configured) return failed(AeroFailure.notConfigured, error = ERROR_NOT_CONFIGURED)

        val preflight = reachability.diagnose(normalized).failure()
        if (preflight != null) return failed(preflight)

        val granted = when (val outcome = mirror.issueReadAttempt(date, sides)) {
            is AeroReadAttemptOutcome.Granted -> outcome
            is AeroReadAttemptOutcome.Refused -> return failed(
                AeroFailure(
                    AeroFailureCode.SNAPSHOT_REFUSED,
                    serverStatus = outcome.status,
                    serverCode = outcome.code,
                ),
                httpStatus = outcome.status,
                error = outcome.code ?: AeroFailureCode.SNAPSHOT_REFUSED.auditCode,
            )
            AeroReadAttemptOutcome.Unreachable -> return failed(
                AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE),
            )
        }

        if (granted.attemptId.isBlank() ||
            granted.date != date ||
            granted.sides != sides ||
            !aeroEndpointAllowed(granted.endpoint, "movimentoitem?_method=PATCH") ||
            granted.payloadBodies.size != sides.size ||
            granted.payloadBodies.any { !aeroServerBodyAllowed(it) }
        ) {
            return failed(AeroFailure(AeroFailureCode.NO_ANSWER, "invalid-read-plan"))
        }

        val raws = mutableListOf<JsonElement>()
        var seats = 0
        for (body in granted.payloadBodies) {
            when (val read = erp.readVerbatim(settings, granted.endpoint, body)) {
                is AeroRawMovementsResult.Ok -> {
                    raws += read.raw
                    seats += read.movements.size
                }
                is AeroRawMovementsResult.Failed -> return failed(read.failure, httpStatus = read.httpStatus)
            }
        }

        val rawResult: JsonElement = if (raws.size == 1) raws.single() else JsonArray(raws)
        return when (val save = mirror.saveRawMovements(granted.attemptId, rawResult)) {
            is AeroSnapshotSave.Saved -> {
                mirrorLogResult(
                    attempt,
                    detail = "$requestedDetail · seats=$seats · saved=${save.counts.saved} · skipped=${save.counts.skipped}",
                    httpStatus = 200,
                    durationMs = System.currentTimeMillis() - startedAt,
                    error = null,
                )
                AeroSyncOutcome.Synced(save.counts)
            }
            is AeroSnapshotSave.Refused -> failed(
                snapshotFailure(save),
                httpStatus = save.status,
                error = save.code ?: AeroFailureCode.SNAPSHOT_REFUSED.auditCode,
            )
            AeroSnapshotSave.Unreachable -> failed(
                AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE),
            )
        }
    }

    private fun snapshotFailure(refused: AeroSnapshotSave.Refused): AeroFailure = AeroFailure(
        if (refused.code == AERO_CLOSED_DAY_CODE) {
            AeroFailureCode.BACKEND_DAY_CLOSED
        } else {
            AeroFailureCode.SNAPSHOT_REFUSED
        },
        serverStatus = refused.status,
        serverCode = refused.code,
    )

    private suspend fun mirrorLogResult(
        attempt: AeroAuditAttempt,
        detail: String,
        httpStatus: Int?,
        durationMs: Long,
        error: String?,
    ) {
        mirror.log(
            attempt.result(
                detail = detail,
                httpStatus = httpStatus,
                durationMs = durationMs,
                error = error,
            ),
        )
    }

    /** Records a queued item that will never be sent, and why. */
    suspend fun logQueueRejected(date: String, launchIds: List<Int>, code: String) {
        mirror.log(
            AeroAudit.request(
                event = AeroAudit.Event.QUEUE_REJECTED,
                destinationUrl = IMPORT_DESTINATION,
                phase = "result",
                detail = "aero_queue_rejected · date=$date · launchIds=${launchIds.joinToString(",")} · code=$code",
                error = code,
            ),
        )
    }

    /**
     * Records launches that never reached [dispatch] because the integration was not configured.
     *
     * The view model stops earlier than this class when there is nothing to send with: the rows stay local and
     * the operator is told. What the log used to miss is that the stop happened at all -- [syncDay] writes its
     * pair for the same fact, and a batch that stayed on the phone read in the log exactly like a batch nobody
     * launched. The pair is the one [dispatch] writes for an unconfigured call, minus the claim: nothing was
     * claimed because nothing was going to be sent. The mirror port never throws, so recording this cannot turn
     * a stored launch into an error.
     */
    suspend fun logNotConfigured(launchIds: List<Int>) {
        for (id in launchIds) {
            val attempt = AeroAuditAttempt(
                event = AeroAudit.Event.DISPATCH,
                destinationUrl = UNCONFIGURED,
                launchId = id,
            )
            val detail = "launch #$id"
            mirror.log(attempt.requested(detail))
            mirror.log(
                attempt.result(
                    detail = "$detail · integração não configurada",
                    durationMs = 0,
                    error = ERROR_NOT_CONFIGURED,
                ),
            )
        }
    }

    /** Retries the audit outbox without waiting for another ERP call. */
    suspend fun flushAudit() {
        mirror.flushAudit()
    }

    suspend fun logImport(
        date: String,
        entLan: Int,
        productCode: String,
        boxes: Int,
        error: String? = null,
    ) {
        mirror.log(
            AeroAudit.request(
                event = AeroAudit.Event.IMPORT,
                destinationUrl = IMPORT_DESTINATION,
                phase = "result",
                detail = "date=$date · ent_lan=$entLan · product=$productCode · boxes=$boxes",
                error = error,
            ),
        )
    }

    private companion object {
        const val UNCONFIGURED = "unconfigured"
        const val IMPORT_DESTINATION = "/api/massas-launch"
        const val ERROR_NOT_CONFIGURED = "AERO_NOT_CONFIGURED"
    }
}
