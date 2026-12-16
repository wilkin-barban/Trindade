package com.trindade.app.salida

import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.contract.models.PhotosResponse
import com.trindade.app.contract.models.SalidaCatalogResponse
import com.trindade.app.contract.models.SalidaCreateRequest
import com.trindade.app.contract.models.SalidaCreateResponse
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaDispatchClaim
import com.trindade.app.contract.models.SalidaDispatchClaimRequest
import com.trindade.app.contract.models.SalidaDispatchRelease
import com.trindade.app.contract.models.SalidaDispatchReleaseRequest
import com.trindade.app.contract.models.SalidaErpResultRequest
import com.trindade.app.contract.models.SalidaErpResultResponse
import com.trindade.app.contract.models.SalidaHistoryResponse
import com.trindade.app.contract.models.SalidaListResponse
import com.trindade.app.contract.models.SalidaMovementItemsInner
import com.trindade.app.contract.models.SalidaMovementReconciliation
import com.trindade.app.contract.models.SalidaPhotoResponse
import com.trindade.app.di.NetworkModule
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.SalidaApi
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * Fase 3 Salida: fail-closed total, cancelación real, incertidumbre verificable y multi-viaje.
 */
class SalidaPhase3Test {

    private lateinit var server: MockWebServer
    private lateinit var api: Phase3SalidaApi
    private lateinit var outbox: Phase3Outbox
    private lateinit var repository: SalidaRepository

    @Before
    fun setUp() {
        server = MockWebServer().also { it.start() }
        api = Phase3SalidaApi()
        outbox = Phase3Outbox()
        repository = SalidaRepository(
            api = api,
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = object : AeroSettingsPort {
                override fun load() = AeroSettings(
                    wsUrl = server.url("/api").toString().trimEnd('/'),
                    username = "operator",
                    password = "secret",
                )
                override fun save(settings: AeroSettings) = Unit
                override fun isConfigured() = true
                override fun syncedAt(date: String): String? = null
                override fun markSynced(date: String, at: String) = Unit
            },
            outbox = outbox,
            audit = SalidaAudit(object : AeroMirrorPort {
                override suspend fun saveRawMovements(
                    attemptId: String,
                    rawResult: kotlinx.serialization.json.JsonElement,
                ) = com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved())
                override suspend fun log(request: AeroAuditLogRequest) = Unit
            }),
            photoClient = null,
        )
    }

    @After
    fun tearDown() = server.shutdown()

    private fun movement(id: Int, count: Int): SalidaCreateResponseMovement = SalidaCreateResponseMovement(
        id = id,
        movementDate = "2026-11-22",
        userId = 1,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "2026-11-22T11:00:00.000Z",
        items = (0 until count).map { idx ->
            SalidaMovementItemsInner(
                id = id * 100 + idx,
                productCode = "1357",
                productName = "PRODUCT",
                block = SalidaMovementItemsInner.Block.embalagens,
                quantity = 20,
                position = idx,
            )
        },
        photos = emptyList(),
        totalUnits = count * 20,
        reconciliation = SalidaMovementReconciliation(
            status = SalidaMovementReconciliation.Status.pending,
            entLans = emptyList(),
            matchedItemIds = emptyList(),
        ),
        erp = null,

        erpUncertainItemIds = emptyList(),
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = emptyList(),
)

    @Test
    fun `a refused claim writes nothing to the erp and releases nothing`() = runBlocking {
        for (status in listOf(403, 409, 500)) {
            api.claimStatus = status
            val outcome = repository.sendToErp(movement(50 + status, 2), "wilkin")
            assertTrue("status $status", outcome is SalidaErpOutcome.Failed)
        }
        assertEquals(0, server.requestCount)
        assertTrue(api.releases.isEmpty())
    }

    @Test
    fun `an invalid plan writes nothing to the erp`() = runBlocking {
        api.planDate = "2026-11-21"
        val outcome = repository.sendToErp(movement(61, 2), "wilkin")
        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `more than eight items travel in disjoint trips under one renewable claim with progress`() = runBlocking {
        repeat(11) { server.enqueue(MockResponse().setBody("""{"success":true}""")) } // 10 escrituras + auto-lectura
        val progress = mutableListOf<SalidaTripProgress>()
        val outcome = repository.sendToErp(movement(62, 10), "wilkin") { progress += it }

        assertTrue(outcome is SalidaErpOutcome.Complete)
        assertEquals(11, server.requestCount)
        assertEquals(listOf(8, 2), api.claimRequests.map { it.first.size })
        assertEquals(
            api.claimRequests[0].first.toSet().intersect(api.claimRequests[1].first.toSet()),
            emptySet<Int>(),
        )
        // Un claim renovable: el segundo viaje presenta el attempt del primero.
        assertEquals(null, api.claimRequests[0].second)
        assertEquals("salida-attempt-62-6200", api.claimRequests[1].second)
        assertTrue(progress.any { it.tripIndex == 1 && it.tripCount == 2 })
        assertTrue(progress.any { it.tripIndex == 2 && it.tripCount == 2 })
        assertEquals(10, progress.last().sentItems)
        assertEquals(10, progress.last().totalItems)
        assertEquals(null, outbox.loadFor(62))
    }

    @Test
    fun `a cut after a confirmed trip never resends the confirmed items`() = runBlocking {
        repeat(8) { server.enqueue(MockResponse().setBody("""{"success":true}""")) }
        // Rechazos ciertos (422): un 500 sería incierto y bloquearía el reintento.
        server.enqueue(MockResponse().setResponseCode(422).setBody("""{"success":false}"""))
        server.enqueue(MockResponse().setResponseCode(422).setBody("""{"success":false}"""))
        server.enqueue(MockResponse().setBody("""{"success":true,"data":[]}""")) // auto-lectura
        val first = repository.sendToErp(movement(63, 10), "wilkin")
        assertTrue(first is SalidaErpOutcome.Partial)
        assertEquals(listOf(6308, 6309), outbox.loadFor(63)?.itemIds)
        val previousAttempt = outbox.loadFor(63)?.attemptId

        repeat(3) { server.enqueue(MockResponse().setBody("""{"success":true}""")) } // 2 escrituras + auto-lectura
        val retry = repository.retryPending(movement(63, 10), "wilkin")
        assertTrue(retry is SalidaErpOutcome.Complete)
        // La recuperación presenta el attempt anterior y solo viaja lo adeudado.
        val recoveryClaim = api.claimRequests.last()
        assertEquals(listOf(6308, 6309), recoveryClaim.first)
        assertEquals(previousAttempt, recoveryClaim.second)
        assertEquals(14, server.requestCount)
    }

    @Test
    fun `uncertainty is persisted and a blind retry writes nothing until verified`() = runBlocking {
        // Corte de transporte sin respuesta: no se sabe si el ERP escribió.
        server.enqueue(MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START))
        val outcome = repository.sendToErp(movement(64, 1), "wilkin")
        assertTrue(outcome is SalidaErpOutcome.Failed)
        assertTrue((outcome as SalidaErpOutcome.Failed).uncertain)
        assertEquals(true, outbox.loadFor(64)?.uncertain)
        assertTrue("the claim must not be released under uncertainty", api.releases.isEmpty())
        val requestsBefore = server.requestCount

        val retry = repository.retryPending(movement(64, 1), "wilkin")
        assertTrue(retry is SalidaErpOutcome.Failed)
        assertTrue((retry as SalidaErpOutcome.Failed).uncertain)
        assertEquals(requestsBefore, server.requestCount)
    }

    @Test
    fun `cancelling an in flight write persists uncertainty and rethrows cancellation`() = runBlocking {
        server.enqueue(
            MockResponse().setBodyDelay(5, TimeUnit.SECONDS).setBody("""{"success":true}"""),
        )
        val job = async { repository.sendToErp(movement(65, 1), "wilkin") }
        delay(300)
        job.cancel()
        try {
            job.await()
            fail("cancellation must propagate, not become a verdict")
        } catch (expected: CancellationException) {
            // expected
        }
        assertEquals(true, outbox.loadFor(65)?.uncertain)
        assertTrue(api.releases.isEmpty())
    }

    private class Phase3SalidaApi : SalidaApi {
        var claimStatus: Int? = null
        var planDate: String = "2026-11-22"
        val claimRequests = mutableListOf<Pair<List<Int>, String?>>()
        val releases = mutableListOf<Pair<Int, String>>()
        private val claimedByMovement = mutableMapOf<Int, List<Int>>()

        override suspend fun claimDispatch(id: Int, body: SalidaDispatchClaimRequest): Response<SalidaDispatchClaim> {
            claimRequests += body.itemIds to body.previousAttemptId
            claimStatus?.let { status ->
                return Response.error(
                    status,
                    """{"code":"CLAIM_REFUSED"}""".toResponseBody("application/json".toMediaType()),
                )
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
            body: SalidaDispatchReleaseRequest,
        ): Response<SalidaDispatchRelease> {
            releases += id to body.attemptId
            return Response.success(SalidaDispatchRelease(movementId = id, released = true))
        }

        override suspend fun recordErpResult(
            id: Int,
            body: SalidaErpResultRequest,
        ): Response<SalidaErpResultResponse> = Response.success(null)

        override suspend fun catalog(): Response<SalidaCatalogResponse> = unused()
        override suspend fun create(body: SalidaCreateRequest): Response<SalidaCreateResponse> = unused()
        override suspend fun day(date: String): Response<SalidaListResponse> = unused()
        override suspend fun history(): Response<SalidaHistoryResponse> = unused()
        override suspend fun photos(id: Int): Response<PhotosResponse> = unused()
        override suspend fun uploadPhoto(id: Int, file: MultipartBody.Part): Response<SalidaPhotoResponse> = unused()
        override suspend fun deleteMovement(
            movementId: Int,
            adminOverride: String?,
            overrideReason: String?,
        ): Response<Unit> = unused()
        override suspend fun deletePhoto(photoId: Int): Response<Unit> = unused()

        private fun <T> unused(): Response<T> = error("unused in phase 3 tests")
    }

    private class Phase3Outbox : SalidaOutboxPort {
        private val entries = linkedMapOf<Int, SalidaOutbox>()
        override fun save(outbox: SalidaOutbox) { entries[outbox.movementId] = outbox }
        override fun load(): SalidaOutbox? = entries.values.firstOrNull()
        override fun loadFor(movementId: Int): SalidaOutbox? = entries[movementId]
        override fun clear() = entries.clear()
        override fun clearFor(movementId: Int) { entries.remove(movementId) }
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
}
