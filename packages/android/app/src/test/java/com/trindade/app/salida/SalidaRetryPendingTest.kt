package com.trindade.app.salida

import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.ErpTrip
import com.trindade.app.aero.withErpTimeout
import com.trindade.app.contract.models.PhotosResponse
import com.trindade.app.contract.models.SalidaCatalogResponse
import com.trindade.app.contract.models.SalidaCreateRequest
import com.trindade.app.contract.models.SalidaCreateResponse
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaDispatchClaim
import com.trindade.app.contract.models.SalidaDispatchRelease
import com.trindade.app.contract.models.SalidaErpResultRequest
import com.trindade.app.contract.models.SalidaErpResultResponse
import com.trindade.app.contract.models.SalidaHistoryResponse
import com.trindade.app.contract.models.SalidaListResponse
import com.trindade.app.contract.models.SalidaMovementErp
import com.trindade.app.contract.models.SalidaMovementItemsInner
import com.trindade.app.contract.models.SalidaMovementReconciliation
import com.trindade.app.contract.models.SalidaPhotoResponse
import com.trindade.app.di.NetworkModule
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.SalidaApi
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * El reenvío de una baja que quedó pendiente.
 *
 * Dos reglas se sostienen acá, y las dos se rompieron en producción. La primera: reenviar al ERP no alcanza,
 * porque el histórico lee el estado del servidor de Trindade y sin `recordErpResult` el documento sigue clavado
 * en `failed` aunque el ERP lo haya recibido. La segunda: la cola local puede no existir -- se reinstaló la app,
 * se limpiaron los datos -- y un movimiento en fallo tiene que poder rearmarse desde sus propios ítems, con la
 * fecha del documento y no la de hoy.
 */
class SalidaRetryPendingTest {

    private lateinit var server: MockWebServer
    private lateinit var api: RecordingSalidaApi
    private lateinit var outbox: InMemoryOutbox
    private lateinit var repository: SalidaRepository

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        api = RecordingSalidaApi()
        outbox = InMemoryOutbox()
        repository = SalidaRepository(
            api = api,
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = FixedSettings(
                AeroSettings(
                    wsUrl = server.url("/api").toString().trimEnd('/'),
                    username = "wilkin",
                    password = "secret",
                ),
            ),
            outbox = outbox,
            audit = SalidaAudit(NoopMirror),
            photoClient = null,
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun body(request: RecordedRequest): String = request.body.readUtf8()

    @Test
    fun `a successful retry records the verdict in trindade so the history stops showing it as failed`() =
        runBlocking {
            server.enqueue(MockResponse().setBody("""{"success":true}"""))
            server.enqueue(MockResponse().setBody("""{"success":true,"data":[]}"""))
            api.planDate = "2026-11-24"
            outbox.save(SalidaOutbox(movementId = 29, date = "2026-11-24", itemIds = listOf(290)))

            val outcome = repository.retryPending()

            assertTrue(outcome is SalidaErpOutcome.Complete)
            assertEquals(listOf(Triple(29, SalidaErpResultRequest.Status.sent, "salida-attempt-29-290")), api.recorded)
        }

    @Test
    fun `an empty outbox rebuilds the trip from the failed movement items and records sent`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        server.enqueue(MockResponse().setBody("""{"success":true,"data":[]}"""))

        val outcome = repository.retryPending(movement(id = 29, status = SalidaMovementErp.Status.failed))

        assertTrue(outcome is SalidaErpOutcome.Complete)
        assertEquals(listOf(Triple(29, SalidaErpResultRequest.Status.sent, "salida-attempt-29-290")), api.recorded)
        // El documento se rearmó con la fecha del movimiento, no con la del teléfono.
        val sent = body(server.takeRequest())
        assertTrue("the rebuilt body must carry the movement date", sent.contains("\"PED_DTA\":\"2026-11-22\""))
        assertTrue(sent.contains("\"PRO_COD\":\"001357\""))
    }

    @Test
    fun `a reconciled movement is never rebuilt, because the erp already has it`() = runBlocking {
        val outcome = repository.retryPending(movement(id = 30, status = SalidaMovementErp.Status.sent))

        assertTrue(outcome is SalidaErpOutcome.Skipped)
        assertTrue(api.recorded.isEmpty())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `no queue and no movement stays a skip, exactly as before`() = runBlocking {
        val outcome = repository.retryPending()

        assertTrue(outcome is SalidaErpOutcome.Skipped)
        assertTrue(api.recorded.isEmpty())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `a failed retry records failed instead of pretending the document travelled`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"success":false}"""))
        api.planDate = "2026-11-24"
        outbox.save(SalidaOutbox(movementId = 31, date = "2026-11-24", itemIds = listOf(310)))

        val outcome = repository.retryPending()

        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertEquals(listOf(Triple(31, SalidaErpResultRequest.Status.failed, "salida-attempt-31-310")), api.recorded)
        // La cola sigue ahí para el próximo intento.
        assertEquals(31, outbox.load()?.movementId)
    }

    @Test
    fun `sendToErp persists outbox before first call and removes only confirmed payloads individually`() = runBlocking {
        val snapshotsAtRequest = mutableListOf<List<Int>>()
        server.dispatcher = object : Dispatcher() {
            private var callIndex = 0
            override fun dispatch(request: RecordedRequest): MockResponse {
                snapshotsAtRequest.add(outbox.loadFor(41)?.itemIds.orEmpty())
                return when (callIndex++) {
                    0, 1 -> MockResponse().setBody("""{"success":true}""")
                    2 -> MockResponse().setResponseCode(422).setBody("""{"success":false,"message":"saldo"}""")
                    else -> MockResponse().setBody("""{"success":true}""")
                }
            }
        }
        val fourItems = multiItemMovement(41, null, listOf("1357", "1356", "1355", "1358"))

        val outcome = repository.sendToErp(fourItems, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Partial)
        assertEquals(
            listOf(
                listOf(4100, 4101, 4102, 4103),
                listOf(4101, 4102, 4103),
                listOf(4102, 4103),
                listOf(4102, 4103),
                // Auto-lectura posterior al parcial: ya solo queda el rechazado cierto.
                listOf(4102),
            ),
            snapshotsAtRequest,
        )
        assertEquals(listOf(4102), outbox.loadFor(41)?.itemIds)
        assertEquals(listOf(Triple(41, SalidaErpResultRequest.Status.partial, "salida-attempt-41-4100")), api.recorded)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().setBody("""{"success":true}""")
        }
        val retryOutcome = repository.retryPending(fourItems, "wilkin")
        assertTrue(retryOutcome is SalidaErpOutcome.Complete)
        assertNull(outbox.loadFor(41))
        assertEquals(7, server.requestCount) // + auto-lecturas
    }

    @Test
    fun `sendToErp breaks loop on transport failure and keeps unsent payloads queued`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Length", "100").setBody("""{"suc"""))
        server.enqueue(MockResponse().setBody("""{"success":true,"data":[]}""")) // auto-lectura
        val fourItems = multiItemMovement(42, null, listOf("1357", "1356", "1355", "1358"))

        val outcome = repository.sendToErp(fourItems, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Partial)
        assertEquals(3, server.requestCount) // 2 escrituras + auto-lectura
        assertEquals(listOf(4201, 4202, 4203), outbox.loadFor(42)?.itemIds)
        assertEquals(listOf(Triple(42, SalidaErpResultRequest.Status.partial, "salida-attempt-42-4200")), api.recorded)
    }

    @Test
    fun `sendToErp persists remaining outbox and partial verdict inside NonCancellable on mid-batch timeout`() =
        runBlocking {
            server.enqueue(MockResponse().setBody("""{"success":true}"""))
            server.enqueue(MockResponse().setBodyDelay(5, TimeUnit.SECONDS).setBody("""{"success":true}"""))
            val threeItems = multiItemMovement(43, null, listOf("1357", "1356", "1355"))

            val trip = withErpTimeout(250L) { repository.sendToErp(threeItems, "wilkin") }

            assertEquals(ErpTrip.TimedOut, trip)
            assertEquals(listOf(4301, 4302), outbox.loadFor(43)?.itemIds)
            assertEquals(listOf(Triple(43, SalidaErpResultRequest.Status.partial, "salida-attempt-43-4300")), api.recorded)
        }

    @Test
    fun `sendToErp persists full outbox and failed verdict inside NonCancellable when first item times out`() =
        runBlocking {
            server.enqueue(MockResponse().setBodyDelay(5, TimeUnit.SECONDS).setBody("""{"success":true}"""))
            val threeItems = multiItemMovement(44, null, listOf("1357", "1356", "1355"))

            val trip = withErpTimeout(250L) { repository.sendToErp(threeItems, "wilkin") }

            assertEquals(ErpTrip.TimedOut, trip)
            assertEquals(listOf(4400, 4401, 4402), outbox.loadFor(44)?.itemIds)
            assertEquals(listOf(Triple(44, SalidaErpResultRequest.Status.failed, "salida-attempt-44-4400")), api.recorded)
        }

    @Test
    fun `retryPending preserves partial backend verdict when prior partial movement fails remaining items`() =
        runBlocking {
            server.enqueue(MockResponse().setResponseCode(500).setBody("""{"success":false}"""))
            api.planDate = "2026-11-24"
            outbox.save(SalidaOutbox(movementId = 45, date = "2026-11-24", itemIds = listOf(450)))
            val partialMovement = movement(id = 45, status = SalidaMovementErp.Status.partial)

            val outcome = repository.retryPending(partialMovement, "wilkin")

            assertTrue(outcome is SalidaErpOutcome.Failed)
            assertEquals(listOf(Triple(45, SalidaErpResultRequest.Status.partial, "salida-attempt-45-450")), api.recorded)
            assertEquals(listOf(450), outbox.loadFor(45)?.itemIds)
        }

    @Test
    fun `claim refusal 403 and 5xx never write to the erp nor declare sent`() = runBlocking {
        for (status in listOf(403, 500)) {
            api.claimStatus = status
            val movement = multiItemMovement(106, null, listOf("1673"))

            val outcome = repository.sendToErp(movement, "wilkin")

            assertTrue("claim $status no escribe", outcome is SalidaErpOutcome.Failed)
            assertEquals(0, server.requestCount)
        }
        // Sin plan no viajó nada en este intento: no se registra veredicto que el servidor
        // rechazaría sin attempt vigente (y que pisaría el estado real del movimiento).
        assertTrue("sin plan no hay veredicto que registrar", api.recorded.isEmpty())
    }

    @Test
    fun `definitive erp refusal of every item releases the claim with its attempt`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(422).setBody("""{"success":false,"message":"saldo"}"""))
        val movement = multiItemMovement(107, null, listOf("1673"))

        val outcome = repository.sendToErp(movement, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertEquals(1, api.releases.size)
        assertEquals(107, api.releases.single().first)
        assertTrue(api.releases.single().second.isNotBlank())
    }

    @Test
    fun `a legacy payload queue maps by product code and never resends the stored body`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        server.enqueue(MockResponse().setBody("""{"success":true,"data":[]}"""))
        outbox.save(
            SalidaOutbox(
                movementId = 108,
                date = "2026-11-22",
                legacyProductCodes = listOf("001356"),
            ),
        )
        val movement = multiItemMovement(108, SalidaMovementErp.Status.failed, listOf("1357", "1356"))

        val outcome = repository.retryPending(movement, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Complete)
        val sent = body(server.takeRequest())
        assertTrue("viaja el cuerpo del servidor para el item mapeado", sent.contains("\"itemId\":10801"))
    }

    @Test
    fun `a legacy queue that does not map exactly sends nothing`() = runBlocking {
        outbox.save(
            SalidaOutbox(
                movementId = 109,
                date = "2026-11-22",
                legacyProductCodes = listOf("009999"),
            ),
        )
        val movement = multiItemMovement(109, SalidaMovementErp.Status.failed, listOf("1357"))

        val outcome = repository.retryPending(movement, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertEquals(0, server.requestCount)
        assertTrue(api.recorded.isEmpty())
    }

    // ---- fixtures ----

    private fun multiItemMovement(
        id: Int,
        status: SalidaMovementErp.Status?,
        codes: List<String>,
    ): SalidaCreateResponseMovement = SalidaCreateResponseMovement(
        id = id,
        movementDate = "2026-11-22",
        userId = 1,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "2026-11-22T11:00:00.000Z",
        items = codes.mapIndexed { idx, code ->
            SalidaMovementItemsInner(
                id = id * 100 + idx,
                productCode = code,
                productName = "PRODUCT $code",
                block = SalidaMovementItemsInner.Block.embalagens,
                quantity = 20,
                position = idx,
            )
        },
        photos = emptyList(),
        totalUnits = codes.size * 20,
        reconciliation = SalidaMovementReconciliation(
            status = SalidaMovementReconciliation.Status.pending,
            entLans = emptyList(),
            matchedItemIds = emptyList(),
        ),
        erp = status?.let { SalidaMovementErp(status = it, message = null, sentAt = "2026-11-22T11:00:00.000Z") },

        erpUncertainItemIds = emptyList(),
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = emptyList(),
)

    private fun movement(id: Int, status: SalidaMovementErp.Status): SalidaCreateResponseMovement =
        SalidaCreateResponseMovement(
            id = id,
            movementDate = "2026-11-22",
            userId = 1,
            username = "wilkin",
            displayName = "Wilkin",
            createdAt = "2026-11-22T11:00:00.000Z",
            items = listOf(
                SalidaMovementItemsInner(
                    id = id * 10,
                    productCode = "1357",
                    productName = "EMBALAG. DISCO 200g",
                    block = SalidaMovementItemsInner.Block.embalagens,
                    quantity = 20,
                    position = 0,
                ),
            ),
            photos = emptyList(),
            totalUnits = 20,
            reconciliation = SalidaMovementReconciliation(
                status = SalidaMovementReconciliation.Status.pending,
                entLans = emptyList(),
                matchedItemIds = emptyList(),
            ),
            erp = SalidaMovementErp(status = status, message = null, sentAt = "2026-11-22T11:00:00.000Z"),

            erpUncertainItemIds = emptyList(),
            erpVerifiedAbsentItemIds = emptyList(),
            erpBlockedItemIds = emptyList(),
)

    @Test
    fun `sendToErp with 10 items across 2 trips settles individually and retries only the refused item`() = runBlocking {
        val tenCodes = listOf("1357", "1356", "1355", "1358", "1359", "1361", "1307", "1625", "1354", "1528")
        server.dispatcher = object : Dispatcher() {
            private var callIdx = 0
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (callIdx++ == 8) MockResponse().setResponseCode(422).setBody("""{"success":false,"message":"saldo"}""")
                else MockResponse().setBody("""{"success":true}""")
        }
        val tenItems = multiItemMovement(101, null, tenCodes)
        val outcome = repository.sendToErp(tenItems, "wilkin")

        assertTrue(outcome is SalidaErpOutcome.Partial)
        assertEquals(listOf(10108), outbox.loadFor(101)?.itemIds)
        assertEquals(listOf(Triple(101, SalidaErpResultRequest.Status.partial, "salida-attempt-101-10108")), api.recorded)
        assertEquals(11, server.requestCount) // 10 escrituras + auto-lectura del parcial

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = MockResponse().setBody("""{"success":true}""")
        }
        val retryOutcome = repository.retryPending(movement(101, SalidaMovementErp.Status.partial), "wilkin")
        assertTrue(retryOutcome is SalidaErpOutcome.Complete)
        assertNull(outbox.loadFor(101))
        assertEquals(13, server.requestCount)
        assertEquals(
            listOf(
                Triple(101, SalidaErpResultRequest.Status.partial, "salida-attempt-101-10108"),
                Triple(101, SalidaErpResultRequest.Status.sent, "salida-attempt-101-10108"),
            ),
            api.recorded,
        )
    }

    @Test
    fun `retryPending on prior partial movement keeps partial status inside NonCancellable even when timeout hits first item`() = runBlocking {
        server.enqueue(MockResponse().setBodyDelay(5, TimeUnit.SECONDS).setBody("""{"success":true}"""))
        api.planDate = "2026-11-26"
        outbox.save(SalidaOutbox(movementId = 102, date = "2026-11-26", itemIds = listOf(10201, 10202)))
        val partialMov = multiItemMovement(102, SalidaMovementErp.Status.partial, listOf("1357", "1354", "1528"))

        val trip = withErpTimeout(200L) { repository.retryPending(partialMov, "wilkin") }

        assertEquals(ErpTrip.TimedOut, trip)
        assertEquals(listOf(10201, 10202), outbox.loadFor(102)?.itemIds)
        assertEquals(listOf(Triple(102, SalidaErpResultRequest.Status.partial, "salida-attempt-102-10201")), api.recorded)
    }

    @Test
    fun `sendToErp when not configured saves outbox so hasPendingOutbox and pendingItemCount remain accurate`() = runBlocking {
        val unconfiguredRepo = SalidaRepository(
            api = api,
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = FixedSettings(AeroSettings()),
            outbox = outbox,
            audit = SalidaAudit(NoopMirror),
            photoClient = null,
        )
        val threeItems = multiItemMovement(103, null, listOf("1357", "1356", "1355"))
        val outcome = unconfiguredRepo.sendToErp(threeItems, "wilkin")

        assertEquals(SalidaErpOutcome.NotConfigured, outcome)
        assertTrue(unconfiguredRepo.hasPendingOutbox(103))
        assertEquals(3, unconfiguredRepo.pendingItemCount(threeItems))
    }

    @Test
    fun `sendToErp while another account holds the claim writes nothing and says so`() = runBlocking {
        api.claimRefusal = """{"code":"SALIDA_DISPATCH_IN_FLIGHT"}"""
        val movement = multiItemMovement(104, null, listOf("1673"))

        val outcome = repository.sendToErp(movement, "jaime")

        assertEquals(SalidaErpOutcome.InFlight, outcome)
        assertEquals("el ERP no se tocó: la baja la está enviando otra cuenta", 0, server.requestCount)
        assertTrue("sin viaje no hay veredicto que guardar", api.recorded.isEmpty())
        assertEquals(listOf(104), api.claims)
    }

    @Test
    fun `a trip lost in transport keeps the claim, because the erp may have written it`() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START)
        }
        val movement = multiItemMovement(105, null, listOf("1673"))

        val outcome = repository.sendToErp(movement, "jaime")

        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertEquals(listOf(105), api.claims)
        assertTrue("sin respuesta no se libera: la escritura es incierta", api.releases.isEmpty())
    }
}

/** Lo único que este test le pide a la API de Trindade: que anote el veredicto que recibió. */
private class RecordingSalidaApi : SalidaApi {
    /** Veredictos registrados: movimiento, estado y attempt del plan que los prueba. */
    val recorded = mutableListOf<Triple<Int, SalidaErpResultRequest.Status, String>>()

    /** Lo que el servidor contesta al reclamo del reenvío; null es un reclamo concedido. */
    var claimRefusal: String? = null
    var claimStatus: Int? = null
    var planDate: String = "2026-11-22"
    val claims = mutableListOf<Int>()
    val claimRequests = mutableListOf<Pair<List<Int>, String?>>()
    val releases = mutableListOf<Pair<Int, String>>()
    private val claimedByMovement = mutableMapOf<Int, List<Int>>()

    override suspend fun claimDispatch(
        id: Int,
        body: com.trindade.app.contract.models.SalidaDispatchClaimRequest,
    ): Response<SalidaDispatchClaim> {
        claims += id
        claimRequests += body.itemIds to body.previousAttemptId
        claimStatus?.let { status ->
            return Response.error(status, """{"code":"CLAIM_REFUSED"}""".toResponseBody("application/json".toMediaType()))
        }
        val refusal = claimRefusal
        if (refusal != null) {
            return Response.error(409, refusal.toResponseBody("application/json".toMediaType()))
        }
        val claimed = if (body.previousAttemptId == null) {
            body.itemIds
        } else {
            (claimedByMovement[id].orEmpty() + body.itemIds).distinct()
        }
        claimedByMovement[id] = claimed
        return Response.success(salidaTestPlan(id, planDate, body.itemIds, claimed))
    }

    override suspend fun releaseDispatch(
        id: Int,
        body: com.trindade.app.contract.models.SalidaDispatchReleaseRequest,
    ): Response<SalidaDispatchRelease> {
        releases += id to body.attemptId
        return Response.success(SalidaDispatchRelease(movementId = id, released = true))
    }

    override suspend fun recordErpResult(id: Int, body: SalidaErpResultRequest): Response<SalidaErpResultResponse> {
        recorded += Triple(id, body.status, body.attemptId)
        return Response.success<SalidaErpResultResponse>(null)
    }

    override suspend fun catalog(): Response<SalidaCatalogResponse> = unused()
    override suspend fun create(body: SalidaCreateRequest): Response<SalidaCreateResponse> = unused()
    override suspend fun day(date: String): Response<SalidaListResponse> = unused()
    override suspend fun history(): Response<SalidaHistoryResponse> = unused()
    override suspend fun photos(id: Int): Response<PhotosResponse> = unused()
    override suspend fun uploadPhoto(id: Int, file: MultipartBody.Part): Response<SalidaPhotoResponse> = unused()
    override suspend fun deleteMovement(movementId: Int, adminOverride: String?, overrideReason: String?): Response<Unit> = unused()
    override suspend fun deletePhoto(photoId: Int): Response<Unit> = unused()

    private fun <T> unused(): Response<T> = error("this test only writes the verdict")
}

/** La cola, en memoria: lo que se prueba es el reenvío, no las preferencias de Android. */
private class InMemoryOutbox : SalidaOutboxPort {
    private val entries = linkedMapOf<Int, SalidaOutbox>()

    override fun save(outbox: SalidaOutbox) {
        entries[outbox.movementId] = outbox
    }

    override fun load(): SalidaOutbox? = entries.values.firstOrNull()

    override fun loadFor(movementId: Int): SalidaOutbox? = entries[movementId]

    override fun clear() {
        entries.clear()
    }

    override fun clearFor(movementId: Int) {
        entries.remove(movementId)
    }

    override fun advance(outbox: SalidaOutbox): SalidaOutbox? {
        val next = outbox.copy(itemIds = outbox.itemIds.drop(8))
        return if (next.isComplete) {
            clearFor(outbox.movementId)
            null
        } else {
            save(next)
            next
        }
    }
}

private class FixedSettings(private val current: AeroSettings) : AeroSettingsPort {
    override fun load(): AeroSettings = current
    override fun save(settings: AeroSettings) = Unit
    override fun isConfigured(): Boolean = current.ready
    override fun syncedAt(date: String): String? = null
    override fun markSynced(date: String, at: String) = Unit
}

/** La auditoría no es lo que este test mide: el viaje al ERP y el veredicto sí. */
private object NoopMirror : AeroMirrorPort {
    override suspend fun saveRawMovements(
        attemptId: String,
        rawResult: kotlinx.serialization.json.JsonElement,
    ): com.trindade.app.aero.AeroSnapshotSave =
        com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved())

    override suspend fun log(request: AeroAuditLogRequest) = Unit
}
