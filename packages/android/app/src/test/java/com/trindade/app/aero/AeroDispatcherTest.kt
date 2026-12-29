package com.trindade.app.aero

import com.trindade.app.network.AeroAuditLogRequest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import com.trindade.app.network.AeroMovementsSaved
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The order of the two trips to the plant.
 *
 * What is asserted here is not that a call happened but that it happened in this position: a dispatch that
 * reaches the ERP before the launch exists locally would leave a seat the app cannot reconcile, and a mirror
 * that stores an empty day after a failed read would make the plant look idle. The fakes record every call in
 * one list so the sequence is readable in the failure message.
 */
class AeroDispatcherTest {

    private val settings = AeroSettings(
        wsUrl = "http://192.168.25.250:1453/api",
        username = "wilkin",
        password = "s3cr3t",
        userCode = "7",
    )

    private val request = AeroDispatchRequest(
        launchId = 42,
        productCode = "1192",
        productName = "MASSA DE PASTEL 500G",
        units = 15.0,
        date = "2026-10-30",
    )

    private class Recorder {
        val calls = mutableListOf<String>()
        val logs = mutableListOf<AeroAuditLogRequest>()
        /** Every server body written verbatim, as (endpoint, body). */
        val payloads = mutableListOf<Pair<String, String>>()
    }

    private class FakeErp(
        private val recorder: Recorder,
        private val entry: AeroWriteResult,
        private val movements: AeroMovementsResult,
    ) : AeroErpPort {
        override suspend fun postVerbatim(
            settings: AeroSettings,
            endpoint: String,
            body: String,
        ): AeroWriteResult {
            recorder.calls += "erp:entry:$endpoint:$body"
            recorder.payloads += endpoint to body
            return entry
        }

        override suspend fun readVerbatim(
            settings: AeroSettings,
            endpoint: String,
            body: String,
        ): AeroRawMovementsResult {
            recorder.calls += "erp:movements:$body"
            return when (val result = movements) {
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

    private class FakeMirror(
        private val recorder: Recorder,
        private val saved: AeroMovementsSaved?,
        private val refusal: AeroSnapshotSave.Refused? = null,
    ) : AeroMirrorPort {
        override suspend fun issueReadAttempt(
            date: String,
            sides: List<String>,
        ): AeroReadAttemptOutcome {
            recorder.calls += "mirror:read-attempt:$date:${sides.joinToString(",")}"
            return AeroReadAttemptOutcome.Granted(
                attemptId = "read-attempt-1",
                endpoint = "movimentoitem?_method=PATCH",
                payloadBodies = sides.map { side -> """{"date":"$date","side":"$side"}""" },
                date = date,
                sides = sides,
            )
        }

        override suspend fun saveRawMovements(
            attemptId: String,
            rawResult: kotlinx.serialization.json.JsonElement,
        ): AeroSnapshotSave {
            recorder.calls += "mirror:save:$attemptId"
            refusal?.let { return it }
            return saved?.let { AeroSnapshotSave.Saved(it) } ?: AeroSnapshotSave.Unreachable
        }

        override suspend fun log(request: AeroAuditLogRequest) {
            recorder.calls += "mirror:log:${request.event}:${request.phase}"
            recorder.logs += request
        }
    }

    private fun dispatcher(
        recorder: Recorder,
        entry: AeroWriteResult = AeroWriteResult.Ok(null),
        movements: AeroMovementsResult = AeroMovementsResult.Ok(emptyList(), skipped = 0),
        saved: AeroMovementsSaved? = AeroMovementsSaved(saved = 0, massas = 0, insumos = 0),
        refusal: AeroSnapshotSave.Refused? = null,
        reachability: AeroDiagnosis = AeroDiagnosis(wifiConnected = true, hostReachable = true),
        claims: AeroDispatchClaimPort = AeroDispatchClaimPort.AlwaysClaimed,
    ) = AeroDispatcher(
        erp = FakeErp(recorder, entry, movements),
        mirror = FakeMirror(recorder, saved, refusal),
        reachability = object : AeroReachabilityPort {
            override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int) = reachability
        },
        claims = claims,
    )

    @Test
    fun `an ERP refusal releases the claim, because nothing was written`() = runTest {
        val recorder = Recorder()
        val calls = mutableListOf<String>()
        val claims = object : AeroDispatchClaimPort {
            override suspend fun claim(launchGroups: List<List<Int>>, previousAttemptId: String?, date: String) =
                AeroDispatchClaimPort.AlwaysClaimed.claim(launchGroups, previousAttemptId, date)
            override suspend fun release(launchIds: List<Int>, attemptId: String) {
                calls += "release:$launchIds:$attemptId"
            }
        }
        val result = dispatcher(
            recorder,
            entry = AeroWriteResult.Failed("HTTP 422", httpStatus = 422, code = AeroFailureCode.ERP_REFUSED),
            claims = claims,
        ).dispatch(settings, request)
        assertTrue(result is AeroDispatchOutcome.Failed)
        assertEquals(1, calls.size)
        assertTrue(calls.single().startsWith("release:[42]:always-claimed-"))
    }

    @Test
    fun `a trip whose answer was lost keeps its claim, because the ERP may have written it`() = runTest {
        val recorder = Recorder()
        val calls = mutableListOf<String>()
        val claims = object : AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): com.trindade.app.massas.DispatchClaim {
                calls += "claim:$launchGroups"
                return AeroDispatchClaimPort.AlwaysClaimed.claim(launchGroups, previousAttemptId, date)
            }
            override suspend fun release(launchIds: List<Int>, attemptId: String) {
                calls += "release:$launchIds"
            }
        }
        val result = dispatcher(recorder, entry = AeroWriteResult.Failed(null), claims = claims)
            .dispatch(settings, request)
        assertTrue(result is AeroDispatchOutcome.Failed)
        // Sin código HTTP la escritura pudo ocurrir: el reclamo se deja vencer en vez de habilitar un reenvío.
        assertEquals(listOf("claim:[[42]]"), calls)
    }

    /**
     * The phone off the plant's Wi-Fi is told so, and the ERP is never called.
     *
     * The failure this covers is the ordinary one: an operator on mobile data taps "enviar ao ERP" and gets an
     * error from a request that never had a chance. Saying "no se pudo hablar con el ERP" sends them to check
     * the address; the truth is that they are on the wrong network, and the fix is a different one.
     */
    @Test
    fun `a phone off the plant's Wi-Fi is reported as a network problem and nothing is sent`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder, reachability = AeroDiagnosis(wifiConnected = false, hostReachable = null))
            .dispatch(settings, request)

        assertEquals(
            AeroDispatchOutcome.Failed(AeroFailure(AeroFailureCode.DIFFERENT_NETWORK)),
            outcome,
        )
        assertTrue("no salió ningún asiento", recorder.payloads.isEmpty())
        assertFalse("la llamada al ERP no se hizo", recorder.calls.any { it.startsWith("erp:") })
        assertTrue("la línea del registro existe", recorder.logs.any { it.error == "AERO_NO_PLANT_WIFI" })
    }

    @Test
    fun `a day's read on the wrong network is not stored over the previous one`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder, reachability = AeroDiagnosis(wifiConnected = true, hostReachable = false))
            .syncDay(settings, "2026-10-30")

        assertEquals(
            AeroSyncOutcome.Failed(AeroFailure(AeroFailureCode.HOST_UNREACHABLE)),
            outcome,
        )
        assertTrue("el snapshot anterior sigue en pie", recorder.calls.none { it.startsWith("mirror:save") })
    }

    @Test
    fun `a dispatch writes the server body verbatim and auto-reads with the plan`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder).dispatch(settings, request)

        assertTrue(outcome is AeroDispatchOutcome.Sent)
        assertTrue((outcome as AeroDispatchOutcome.Sent).autoRead is AeroAutoReadOutcome.Done)
        assertEquals(listOf("entradasitem" to """{"launchIds":[42]}"""), recorder.payloads)
        assertTrue(recorder.calls.any { it.startsWith("mirror:save:always-read-") })
        val pair = recorder.logs.filter { it.event == AeroAudit.Event.DISPATCH }
        assertEquals(2, pair.size)
        assertEquals("requested", pair[0].phase)
        assertEquals("result", pair[1].phase)
        assertEquals("the two lines are one attempt", pair[0].attemptId, pair[1].attemptId)
        assertEquals(42, pair[1].launchId)
        assertTrue("the APK version travels with the line", !pair[1].appVersion.isNullOrBlank())
        assertTrue("the build number travels with the line", (pair[1].buildNumber ?: 0) > 0)
    }

    @Test
    fun `launches of different owners never share a server payload`() = runTest {
        val recorder = Recorder()

        // El operador lo nombra el payload del servidor desde el dueño local; el cliente solo
        // garantiza que dueños distintos no se mezclan en un grupo.
        val batch = dispatcher(recorder).dispatchBatch(
            settings,
            listOf(
                request.copy(operatorName = "Jaime"),
                request.copy(launchId = 43, operatorName = "Wilkin"),
                request.copy(launchId = 44, operatorName = "jaime"),
            ),
        )

        assertEquals(3, batch.sentLaunchIds.size)
        assertEquals(
            listOf("""{"launchIds":[42,44]}""", """{"launchIds":[43]}"""),
            recorder.payloads.map { it.second },
        )
    }

    @Test
    fun `an ERP that never answers leaves the row pending and says so in the log`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder, entry = AeroWriteResult.Failed(null)).dispatch(settings, request)

        assertEquals(
            AeroFailure(AeroFailureCode.NO_ANSWER),
            (outcome as AeroDispatchOutcome.Failed).failure,
        )
        val log = recorder.logs.last { it.event == AeroAudit.Event.DISPATCH }
        assertEquals(AeroAudit.Event.DISPATCH, log.event)
        assertEquals("result", log.phase)
        assertNull("A transport failure has no status to report", log.httpStatus)
        assertTrue(log.note!!.startsWith(AeroAudit.PREFIX))
        assertTrue(log.note!!.contains("#42"))
    }

    @Test
    fun `an ERP that refuses keeps its own sentence`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(
            recorder,
            entry = AeroWriteResult.Failed(
                "produto inexistente",
                httpStatus = 200,
                code = AeroFailureCode.ERP_REFUSED,
            ),
        ).dispatch(settings, request)

        assertEquals(
            AeroFailure(AeroFailureCode.ERP_REFUSED, "produto inexistente", serverStatus = 200),
            (outcome as AeroDispatchOutcome.Failed).failure,
        )
        assertEquals(200, recorder.logs.last { it.event == AeroAudit.Event.DISPATCH }.httpStatus)
    }

    @Test
    fun `an unconfigured integration calls nothing and writes the line that says so`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder).dispatch(AeroSettings(), request)

        assertEquals(AeroDispatchOutcome.Failed(AeroFailure.notConfigured), outcome)
        // The ERP is never touched, and that is the point: no entry payload, no read, nothing against the plant.
        assertTrue(recorder.payloads.isEmpty())
        // And it is no longer silent: the log keeps the attempt, the launch it was about and the reason.
        val line = recorder.logs.last()
        assertEquals(AeroAudit.Event.DISPATCH, line.event)
        assertEquals("AERO_NOT_CONFIGURED", line.error)
        assertEquals("unconfigured", line.destinationUrl)
        assertTrue(line.note!!.contains("#42"))
    }

    @Test
    fun `an unconfigured sync writes its own line and reads nothing`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder).syncDay(AeroSettings(), "2026-10-30")

        assertEquals(AeroSyncOutcome.Failed(AeroFailure.notConfigured), outcome)
        assertEquals(emptyList<String>(), recorder.calls.filter { it.startsWith("erp:") })
        val line = recorder.logs.last()
        assertEquals(AeroAudit.Event.SYNC, line.event)
        assertEquals("AERO_NOT_CONFIGURED", line.error)
        assertTrue(line.note!!.contains("date=2026-10-30"))
    }

    @Test
    fun `an imported seat is recorded with the seat and the boxes it took`() = runTest {
        val recorder = Recorder()

        dispatcher(recorder).logImport(date = "2026-10-30", entLan = 3010, productCode = "001192", boxes = 4)

        val line = recorder.logs.single()
        assertEquals(AeroAudit.Event.IMPORT, line.event)
        // An import is an outcome, not a placeholder: it is written once, after the backend answered, so
        // its phase is the same `result` the web writes for the same event. `response` is the old spelling
        // the server still accepts, and a reader filtering by phase would put this line in the wrong half.
        assertEquals("result", line.phase)
        assertEquals("/api/massas-launch", line.destinationUrl)
        assertEquals(null, line.error)
        assertEquals("android", line.client)
        assertTrue(line.note!!.contains("ent_lan=3010"))
        assertTrue(line.note!!.contains("boxes=4"))
    }

    @Test
    fun `an import the backend refused keeps the code it answered`() = runTest {
        val recorder = Recorder()

        dispatcher(recorder).logImport(
            date = "2026-10-30",
            entLan = 3010,
            productCode = "001192",
            boxes = 4,
            error = "MASSAS_OPERATOR_INACTIVE",
        )

        assertEquals("MASSAS_OPERATOR_INACTIVE", recorder.logs.single().error)
    }

    @Test
    fun `a sync reads the plant before storing the snapshot`() = runTest {
        val recorder = Recorder()
        val seat = AeroErpMovement(
            entLan = 900,
            productCode = "001192",
            productDesc = "MASSA DE PASTEL 500G",
            quantity = 15.0,
            entryDate = "2026-10-30",
            operatorName = "WILKIN",
            movementType = "E",
        )

        val outcome = dispatcher(
            recorder,
            movements = AeroMovementsResult.Ok(listOf(seat), skipped = 0),
            saved = AeroMovementsSaved(saved = 1, massas = 1, insumos = 0),
        ).syncDay(settings, "2026-10-30")

        assertEquals(AeroSyncOutcome.Synced(AeroMovementsSaved(saved = 1, massas = 1, insumos = 0)), outcome)
        assertEquals(
            listOf(
                "mirror:log:read_history:requested",
                "mirror:read-attempt:2026-10-30:E",
                """erp:movements:{"date":"2026-10-30","side":"E"}""",
                "mirror:save:read-attempt-1",
                "mirror:log:read_history:result",
            ),
            recorder.calls,
        )
        assertTrue(recorder.logs.last().note!!.contains("saved=1"))
    }

    @Test
    fun `a failed read never stores an empty day`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(recorder, movements = AeroMovementsResult.Failed(null))
            .syncDay(settings, "2026-10-30")

        assertEquals(AeroSyncOutcome.Failed(AeroFailure(AeroFailureCode.NO_ANSWER)), outcome)
        assertEquals(
            "a network blip must leave yesterday's snapshot standing",
            false,
            recorder.calls.any { it.startsWith("mirror:save") },
        )
    }

    /**
     * A day the backend closed is named as such, and nothing about it invites a retry.
     *
     * The ERP read worked and the snapshot arrived; the server refused it because that date is already
     * history. Reporting the generic "the server did not keep the day" sends the operator to try again on a
     * write that cannot succeed until somebody reopens the day, so the closed-day code is its own failure and
     * is not retryable.
     */
    @Test
    fun `maps a closed-day snapshot to a non retryable failure`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(
            recorder,
            refusal = AeroSnapshotSave.Refused(status = 409, code = "MASSAS_HISTORY_FROZEN"),
        ).syncDay(settings, "2026-10-30")

        val failure = (outcome as AeroSyncOutcome.Failed).failure
        assertEquals(AeroFailureCode.BACKEND_DAY_CLOSED, failure.code)
        assertEquals(409, failure.serverStatus)
        assertEquals("MASSAS_HISTORY_FROZEN", failure.serverCode)
        assertEquals(false, failure.retryable)
        // The log line keeps the backend's own code, so the reason survives in the trail.
        assertEquals("MASSAS_HISTORY_FROZEN", recorder.logs.last().error)
    }

    @Test
    fun `a phone without the plant network never claims, because nothing will be written`() = runTest {
        // El preflight va antes del reclamo: sin red de planta no se bloquea la fila diez minutos.
        val recorder = Recorder()
        val calls = mutableListOf<String>()
        val claims = object : AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): com.trindade.app.massas.DispatchClaim {
                calls += "claim:$launchGroups"
                return AeroDispatchClaimPort.AlwaysClaimed.claim(launchGroups, previousAttemptId, date)
            }
            override suspend fun release(launchIds: List<Int>, attemptId: String) {
                calls += "release:$launchIds"
            }
        }

        val outcome = dispatcher(recorder, reachability = AeroDiagnosis(wifiConnected = false, hostReachable = null), claims = claims)
            .dispatch(settings, request)

        assertTrue(outcome is AeroDispatchOutcome.Failed)
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun `a backend that never answers is reported as unreachable, not as a refusal`() = runTest {
        val recorder = Recorder()

        // The day was read from the plant and lost on the way home. Saying "refused" here would send the
        // operator to look at the plant or at the day, when the only thing that failed was Trindade's own
        // server: the plant never said anything about this read.
        val outcome = dispatcher(recorder, saved = null).syncDay(settings, "2026-10-30")

        val failure = (outcome as AeroSyncOutcome.Failed).failure
        assertEquals(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE, failure.code)
        assertEquals(true, failure.retryable)
        assertEquals("AERO_SNAPSHOT_BACKEND_UNREACHABLE", failure.code.auditCode)
        assertEquals("AERO_SNAPSHOT_BACKEND_UNREACHABLE", recorder.logs.last().error)
    }

    @Test
    fun `a backend that answers a refusal still reports the snapshot as refused`() = runTest {
        val recorder = Recorder()

        val outcome = dispatcher(
            recorder,
            refusal = AeroSnapshotSave.Refused(status = 500, code = "SNAPSHOT_WRITE_FAILED"),
        ).syncDay(settings, "2026-10-30")

        val failure = (outcome as AeroSyncOutcome.Failed).failure
        assertEquals(AeroFailureCode.SNAPSHOT_REFUSED, failure.code)
        assertEquals(500, failure.serverStatus)
        assertEquals("SNAPSHOT_WRITE_FAILED", failure.serverCode)
        assertEquals("SNAPSHOT_WRITE_FAILED", recorder.logs.last().error)
    }
    @Test
    fun `claim unknown 403 and 409 never write to the ERP`() = runTest {
        val refusals = listOf(
            com.trindade.app.massas.DispatchClaim.Unknown(null),
            com.trindade.app.massas.DispatchClaim.Unknown(500),
            com.trindade.app.massas.DispatchClaim.NotOwner,
            com.trindade.app.massas.DispatchClaim.InFlight,
            com.trindade.app.massas.DispatchClaim.AlreadySent,
        )
        for (refusal in refusals) {
            val recorder = Recorder()
            val claims = object : AeroDispatchClaimPort {
                override suspend fun claim(
                    launchGroups: List<List<Int>>,
                    previousAttemptId: String?,
                    date: String,
                ) = refusal
            }
            val outcome = dispatcher(recorder, claims = claims).dispatch(settings, request)
            assertTrue("$refusal no escribe", outcome is AeroDispatchOutcome.Failed)
            assertTrue("$refusal no toca el ERP", recorder.payloads.isEmpty())
        }
    }

    @Test
    fun `more than eight groups travel in chained trips`() = runTest {
        val recorder = Recorder()
        val seen = mutableListOf<Pair<List<List<Int>>, String?>>()
        val claims = object : AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): com.trindade.app.massas.DispatchClaim {
                seen += launchGroups to previousAttemptId
                return AeroDispatchClaimPort.AlwaysClaimed.claim(launchGroups, previousAttemptId, date)
            }
        }
        val requests = (1..10).map { index ->
            request.copy(launchId = index, productCode = "10$index")
        }
        val batch = dispatcher(recorder, claims = claims).dispatchBatch(settings, requests)

        assertEquals(10, batch.sentLaunchIds.size)
        assertEquals(2, seen.size)
        assertEquals(8, seen[0].first.size)
        assertEquals(null, seen[0].second)
        assertEquals(2, seen[1].first.size)
        assertTrue(seen[1].second!!.startsWith("always-claimed-"))
        assertEquals(10, recorder.payloads.size)
    }

    @Test
    fun `an invalid plan is released before any write`() = runTest {
        val recorder = Recorder()
        val calls = mutableListOf<String>()
        val claims = object : AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): com.trindade.app.massas.DispatchClaim {
                val granted = AeroDispatchClaimPort.AlwaysClaimed
                    .claim(launchGroups, previousAttemptId, date)
                    as com.trindade.app.massas.DispatchClaim.Granted
                return granted.copy(plan = granted.plan.copy(payloadBodies = emptyList()))
            }

            override suspend fun release(launchIds: List<Int>, attemptId: String) {
                calls += "release:$launchIds:$attemptId"
            }
        }
        val outcome = dispatcher(recorder, claims = claims).dispatch(settings, request)

        assertTrue(outcome is AeroDispatchOutcome.Failed)
        assertTrue(recorder.payloads.isEmpty())
        assertEquals(1, calls.size)
        assertTrue(calls.single().startsWith("release:[42]:always-claimed-"))
    }

    @Test
    fun `verifying one exit reads only side S`() = runTest {
        val recorder = Recorder()
        val outcome = dispatcher(recorder).syncDay(settings, "2026-12-16", sides = listOf("S"))

        assertTrue(outcome is AeroSyncOutcome.Synced)
        assertTrue(recorder.calls.contains("mirror:read-attempt:2026-12-16:S"))
        assertEquals(1, recorder.calls.count { it.startsWith("erp:movements:") })
    }

    @Test
    fun `sync with exits sends both raw envelopes in side order`() = runTest {
        val recorder = Recorder()
        val outcome = dispatcher(recorder).syncDay(settings, "2026-10-30", includeExits = true)

        assertTrue(outcome is AeroSyncOutcome.Synced)
        assertTrue(
            recorder.calls.contains("mirror:read-attempt:2026-10-30:E,S"),
        )
        assertEquals(
            2,
            recorder.calls.count { it.startsWith("erp:movements:") },
        )
    }

}

/**
 * The note the plant's log will read.
 *
 * The prefix is how a line is attributed to this client, so the tests are about it surviving: the 256-character
 * column is trimmed from the end, never from the front.
 */
class AeroAuditTest {

    @Test
    fun `the prefix names the client and the transport`() {
        assertEquals("Android App / ERP · client=android · via=native", AeroAudit.PREFIX)
        assertEquals(AeroAudit.PREFIX, AeroAudit.note(null))
        assertEquals(AeroAudit.PREFIX, AeroAudit.note("   "))
    }

    @Test
    fun `a detail follows the prefix`() {
        assertEquals("${AeroAudit.PREFIX} · launch #7", AeroAudit.note("launch #7"))
    }

    @Test
    fun `a note never exceeds the column, and the prefix is what survives`() {
        val note = AeroAudit.note("x".repeat(400))

        assertEquals(AeroAudit.NOTE_MAX, note.length)
        assertTrue(note.startsWith(AeroAudit.PREFIX))
        assertTrue(note.endsWith("x"))
    }

    @Test
    fun `the request carries the prefixed note`() {
        val request = AeroAudit.request(
            event = AeroAudit.Event.DISPATCH,
            destinationUrl = "http://192.168.25.250:1453/api/entradasitem",
            phase = "result",
            httpStatus = 200,
            durationMs = 1840,
            detail = "launch #42",
        )

        assertEquals(AeroAudit.Event.DISPATCH, request.event)
        assertEquals("result", request.phase)
        assertEquals(200, request.httpStatus)
        assertEquals("${AeroAudit.PREFIX} · launch #42", request.note)
    }
}
