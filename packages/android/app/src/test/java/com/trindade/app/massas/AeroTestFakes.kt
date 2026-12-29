package com.trindade.app.massas

import com.trindade.app.aero.AeroDiagnosis
import com.trindade.app.aero.AeroErpPort
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroMovementsResult
import com.trindade.app.aero.AeroRawMovementsResult
import com.trindade.app.aero.AeroReadAttemptOutcome
import com.trindade.app.aero.AeroQueue
import com.trindade.app.aero.AeroQueuePort
import com.trindade.app.aero.AeroQueueRead
import com.trindade.app.aero.AeroReachabilityPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroSnapshotSave
import com.trindade.app.aero.AeroWriteResult
import com.trindade.app.aero.TabletAckPort
import com.trindade.app.aero.encodeAeroQueue
import com.trindade.app.aero.readAeroQueueResult
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.AeroMovementsSaved
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * The device-owned state of a launch screen, in memory.
 *
 * The two stores behind these ports need a Context and the Keystore; the view model's decisions do not, and
 * testing them should not require either. The real classes stay the only shipping implementations.
 */
class FakeSettingsPort(
    var settings: AeroSettings = AeroSettings(),
) : AeroSettingsPort {
    val syncedAt = mutableMapOf<String, String>()
    var savedCount = 0

    override fun load(): AeroSettings = settings

    override fun save(settings: AeroSettings) {
        this.settings = settings
        savedCount++
    }

    override fun isConfigured(): Boolean = settings.ready

    override fun syncedAt(date: String): String? = syncedAt[date]

    override fun markSynced(date: String, at: String) {
        syncedAt[date] = at
    }
}

/**
 * La cola en memoria, y con el mismo contrato que el archivo real.
 *
 * `seed` es lo que quedó guardado antes de que la app se cerrara: un test lo usa para abrir el día con un
 * pendiente de ayer y comprobar que la apertura lo reintenta sin que nadie toque un botón.
 */
class FakeQueuePort(seed: AeroQueue? = null) : AeroQueuePort {
    /** Lo guardado, en la misma forma que el archivo real: así el TTL y el descarte se ejercen de verdad. */
    private var raw: String? = seed?.let(::encodeAeroQueue)
    var writes = 0
    var clears = 0

    val stored: AeroQueue? get() = (readAeroQueueResult(raw) as? AeroQueueRead.Pending)?.queue

    override fun read(now: Long): AeroQueue? = (readAeroQueueResult(raw, now) as? AeroQueueRead.Pending)?.queue

    override fun readResult(now: Long): AeroQueueRead = readAeroQueueResult(raw, now)

    override fun write(queue: AeroQueue) {
        writes++
        raw = if (queue.isEmpty) null else encodeAeroQueue(queue)
    }

    override fun clear() {
        clears++
        raw = null
    }
}

class FakeAckPort(initial: Set<Int> = emptySet()) : TabletAckPort {
    val acked = initial.toMutableSet()

    override fun ackedIds(): Set<Int> = acked.toSet()

    override fun ack(launchId: Int) {
        acked += launchId
    }

    override fun unack(launchId: Int) {
        acked -= launchId
    }
}

/** Un cuerpo del servidor tal como viajó al ERP fake: endpoint y bytes verbatim. */
data class RecordedBody(val endpoint: String, val body: String) {
    /** Launch ids del plan sintético AlwaysClaimed, si el cuerpo los declara. */
    val launchIds: List<Int>
        get() = Regex("\"launchIds\":\\[([0-9,]+)\\]").find(body)
            ?.groupValues?.get(1)?.split(",")?.mapNotNull { it.toIntOrNull() }
            ?: emptyList()
}

/**
 * The plant, answering whatever the test asks and recording what it was asked.
 *
 * Fase 2: registra cuerpos verbatim del plan, no payloads construidos por el cliente.
 */
class FakeErpPort : AeroErpPort {
    var writeResult: AeroWriteResult = AeroWriteResult.Ok(null)

    /** What the plant answers, one per call, when a test needs a batch that does not succeed as a block. */
    val writeResults = ArrayDeque<AeroWriteResult>()
    var movementsResult: AeroMovementsResult = AeroMovementsResult.Ok(emptyList(), skipped = 0)
    val payloads = mutableListOf<RecordedBody>()
    val readBodies = mutableListOf<RecordedBody>()
    var readDates = mutableListOf<String>()

    var readGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    var entryGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** Cuántas escrituras llegaron al ERP, incluidas las que el gate tiene detenidas. */
    val entryCalls: Int get() = payloads.size

    override suspend fun postVerbatim(
        settings: AeroSettings,
        endpoint: String,
        body: String,
    ): AeroWriteResult {
        payloads += RecordedBody(endpoint, body)
        entryGate?.await()
        return writeResults.removeFirstOrNull() ?: writeResult
    }

    override suspend fun readVerbatim(
        settings: AeroSettings,
        endpoint: String,
        body: String,
    ): AeroRawMovementsResult {
        readBodies += RecordedBody(endpoint, body)
        readDates += Regex("\"date\"\\s*:\\s*\"([^\"]+)\"").find(body)?.groupValues?.get(1)
            ?: Regex("\"ENTSAI\"\\s*:\\s*\"([^\"]+)\"").find(body)?.groupValues?.get(1)
            ?: ""
        readGate?.await()
        return when (val result = movementsResult) {
            is AeroMovementsResult.Ok -> AeroRawMovementsResult.Ok(
                raw = buildJsonObject {
                    put("success", true)
                    putJsonArray("data") {}
                },
                movements = result.movements,
                skipped = result.skipped,
            )
            is AeroMovementsResult.Failed ->
                AeroRawMovementsResult.Failed(result.message, result.httpStatus, result.code)
        }
    }
}

/** The backend's side: read-attempts, raw ingests and the shared log. */
class FakeMirrorPort : AeroMirrorPort {
    val logs = mutableListOf<AeroAuditLogRequest>()
    val readAttempts = mutableListOf<Pair<String, List<String>>>()
    val snapshots = mutableListOf<Pair<String, JsonElement>>()
    var saved: AeroMovementsSaved = AeroMovementsSaved(saved = 0, massas = 0, insumos = 0)
    var failSnapshot = false
    var refusedSnapshot: AeroSnapshotSave.Refused? = null
    var readAttemptOutcome: AeroReadAttemptOutcome? = null
    private var counter = 0

    /** Lo que el backend habría guardado, para que el repositorio del test lo devuelva. */
    var onSave: ((String, JsonElement) -> Unit)? = null

    override suspend fun issueReadAttempt(
        date: String,
        sides: List<String>,
    ): AeroReadAttemptOutcome {
        readAttempts += date to sides
        readAttemptOutcome?.let { return it }
        counter += 1
        return AeroReadAttemptOutcome.Granted(
            attemptId = "read-attempt-$counter",
            endpoint = "movimentoitem?_method=PATCH",
            payloadBodies = sides.map { side -> """{"date":"$date","side":"$side"}""" },
            date = date,
            sides = sides,
        )
    }

    override suspend fun saveRawMovements(
        attemptId: String,
        rawResult: JsonElement,
    ): AeroSnapshotSave {
        snapshots += attemptId to rawResult
        onSave?.invoke(attemptId, rawResult)
        return when {
            refusedSnapshot != null -> refusedSnapshot!!
            failSnapshot -> AeroSnapshotSave.Unreachable
            else -> AeroSnapshotSave.Saved(saved)
        }
    }

    override suspend fun log(request: AeroAuditLogRequest) {
        logs += request
    }
}

/**
 * The phone's network, as the gate asks it.
 *
 * On the plant Wi-Fi with the host answering is the ordinary case and the default, because a test that is not
 * about the network must not have to say so. A test that is about it flips one of the two and asserts the
 * sentence the operator reads.
 */
class FakeReachability(
    var wifiConnected: Boolean = true,
    var hostReachable: Boolean? = true,
) : AeroReachabilityPort {
    var calls = 0

    override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int): AeroDiagnosis {
        calls++
        return AeroDiagnosis(wifiConnected = wifiConnected, hostReachable = hostReachable)
    }
}
