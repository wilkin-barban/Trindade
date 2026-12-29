package com.trindade.app.aero

import android.util.Log
import com.trindade.app.contract.models.AeroMovementsReadAttemptRequest
import com.trindade.app.massas.repairErpEncoding
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.AeroMovementsFromReadAttemptBody
import com.trindade.app.network.AeroStoredMovement
import com.trindade.app.network.MassasApi
import com.trindade.app.network.runCatchingCancellable
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.JsonElement

/**
 * The two ends of a dispatch, wired to the clients that actually speak.
 *
 * Thin on purpose: every decision lives in [AeroDispatcher] and every byte on the wire lives in the
 * clients. This file only exists so the sequence can be tested without Android, and so Hilt has
 * something to build. Bodies travel verbatim from the server plan to the ERP and back.
 */
@Singleton
class AeroErpAdapter @Inject constructor(
    private val client: AeroErpClient,
) : AeroErpPort {
    override suspend fun postVerbatim(
        settings: AeroSettings,
        endpoint: String,
        body: String,
    ): AeroWriteResult {
        val url = settings.normalizedWsUrl ?: return AeroWriteResult.Failed(null)
        return client.postVerbatim(url, settings.username, settings.password, endpoint, body)
    }

    override suspend fun readVerbatim(
        settings: AeroSettings,
        endpoint: String,
        body: String,
    ): AeroRawMovementsResult {
        val url = settings.normalizedWsUrl ?: return AeroRawMovementsResult.Failed(null)
        return client.readVerbatim(url, settings.username, settings.password, endpoint, body)
    }
}

/**
 * The backend's copy of the plant day, plus the shared audit log.
 *
 * The mirror is written only from a read-attempt with the raw ERP answer: this adapter never maps
 * seats into a snapshot. Both calls keep the backend's status/code apart from no-answer, because a
 * closed day and a lost network earn different sentences.
 */
@Singleton
class AeroMirrorAdapter @Inject constructor(
    private val api: MassasApi,
    private val auditOutbox: AeroAuditOutboxPort,
) : AeroMirrorPort {

    /** Test/legacy construction: sends immediately without Android-backed persistence. */
    constructor(api: MassasApi) : this(api, InMemoryAeroAuditOutbox())

    override suspend fun issueReadAttempt(
        date: String,
        sides: List<String>,
    ): AeroReadAttemptOutcome {
        val request = AeroMovementsReadAttemptRequest(
            date = date,
            sides = sides.map { side ->
                when (side) {
                    "E" -> AeroMovementsReadAttemptRequest.Sides.E
                    "S" -> AeroMovementsReadAttemptRequest.Sides.S
                    else -> return AeroReadAttemptOutcome.Refused(400, "INVALID_MOVEMENTS")
                }
            },
        )
        val response = runCatchingCancellable { api.readAttempts(request) }.getOrNull()
            ?: return AeroReadAttemptOutcome.Unreachable
        if (!response.isSuccessful) {
            val code = response.errorBody()?.string()?.let(::serverCodeOf)
            return AeroReadAttemptOutcome.Refused(response.code(), code)
        }
        val body = response.body() ?: return AeroReadAttemptOutcome.Unreachable
        return AeroReadAttemptOutcome.Granted(
            attemptId = body.attemptId,
            endpoint = body.endpoint.value,
            payloadBodies = body.payloadBodies,
            date = body.date,
            sides = body.sides.map { it.value },
        )
    }

    override suspend fun saveRawMovements(
        attemptId: String,
        rawResult: JsonElement,
    ): AeroSnapshotSave {
        val response = runCatchingCancellable {
            api.fromReadAttempt(AeroMovementsFromReadAttemptBody(attemptId, rawResult))
        }.getOrNull() ?: return AeroSnapshotSave.Unreachable
        if (!response.isSuccessful) {
            val code = response.errorBody()?.string()?.let(::serverCodeOf)
            return AeroSnapshotSave.Refused(response.code(), code)
        }
        val saved = response.body() ?: return AeroSnapshotSave.Unreachable
        return AeroSnapshotSave.Saved(saved)
    }

    /**
     * Appends one line and, when the backend refuses it, says so locally.
     *
     * The line is kept before it is sent; a successful POST removes it and a failed one leaves it
     * for the next launch, sync or screen open. The launch itself never waits on this outcome.
     */
    override suspend fun log(request: AeroAuditLogRequest) {
        auditOutbox.enqueue(request)
        flushAudit()
    }

    override suspend fun flushAudit() {
        for (queued in auditOutbox.pending()) {
            val response = runCatchingCancellable { api.logEvent(queued.request) }.getOrNull()
            if (response == null) {
                warn(AeroAudit.rejection(null, null))
                break
            }
            if (response.isSuccessful) {
                auditOutbox.remove(listOf(queued))
                continue
            }
            warn(AeroAudit.rejection(response.code(), response.errorBody()?.string()))
            // A malformed line is not retried forever: the server rejected its shape, not its timing.
            if (response.code() == 400 || response.code() == 404 || response.code() == 422) {
                auditOutbox.remove(listOf(queued))
                continue
            }
            break
        }
    }

    private fun serverCodeOf(body: String): String? =
        SERVER_CODE.find(body)?.groupValues?.getOrNull(1)

    /** Logcat in the app; a no-op in JVM tests, where `android.util.Log` is a stub. */
    private fun warn(message: String) {
        runCatching { Log.w(LOG_TAG, message) }
    }

    private companion object {
        const val LOG_TAG = "AeroAudit"
        val SERVER_CODE = Regex("\"code\"\\s*:\\s*\"([A-Z0-9_]+)\"")
    }
}

/**
 * The stored snapshot read back as the domain's day.
 *
 * The backend keeps the ERP's own column names; the screen reasons in the names the web already uses.
 */
fun AeroStoredMovement.toLogic(): AeroErpMovement = AeroErpMovement(
    entLan = entLan,
    productCode = productCode,
    productDesc = repairErpEncoding(productDesc),
    quantity = quantity,
    entryDate = entryDate,
    operatorName = repairErpEncoding(operatorName),
    movementType = movementType,
    ownerUserId = ownerUserId,
    ownerStatus = ownerStatus,
)
