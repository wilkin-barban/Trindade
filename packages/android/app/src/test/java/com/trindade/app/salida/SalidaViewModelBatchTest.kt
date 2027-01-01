package com.trindade.app.salida

import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.ERP_DISPATCH_TIMEOUT_MS
import com.trindade.app.contract.models.PhotosResponse
import com.trindade.app.contract.models.SalidaCatalogResponse
import com.trindade.app.contract.models.SalidaCreateRequest
import com.trindade.app.contract.models.SalidaCreateResponse
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaErpResultRequest
import com.trindade.app.contract.models.SalidaErpResultResponse
import com.trindade.app.contract.models.SalidaHistoryResponse
import com.trindade.app.contract.models.SalidaHistoryResponseDaysInner
import com.trindade.app.contract.models.SalidaListResponse
import com.trindade.app.contract.models.SalidaMovementErp
import com.trindade.app.contract.models.SalidaMovementItemsInner
import com.trindade.app.contract.models.SalidaMovementLock
import com.trindade.app.contract.models.SalidaMovementReconciliation
import com.trindade.app.contract.models.SalidaPhotoResponse
import com.trindade.app.di.NetworkModule
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.AeroMovementsStoredDay
import com.trindade.app.network.SalidaApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MultipartBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

@OptIn(ExperimentalCoroutinesApi::class)
class SalidaViewModelBatchTest {

    private class StubSalidaApi : SalidaApi {
        override suspend fun catalog(): Response<SalidaCatalogResponse> = Response.success(null)
        override suspend fun create(body: SalidaCreateRequest): Response<SalidaCreateResponse> = Response.success(null)
        override suspend fun day(date: String): Response<SalidaListResponse> = Response.success(null)
        override suspend fun history(): Response<SalidaHistoryResponse> = Response.success(null)
        override suspend fun claimDispatch(
            id: Int,
            body: com.trindade.app.contract.models.SalidaDispatchClaimRequest,
        ): Response<com.trindade.app.contract.models.SalidaDispatchClaim> =
            Response.success(salidaTestPlan(id, "2026-11-26", body.itemIds))

    override suspend fun releaseDispatch(
            id: Int,
            body: com.trindade.app.contract.models.SalidaDispatchReleaseRequest,
        ): Response<com.trindade.app.contract.models.SalidaDispatchRelease> =
        Response.success(com.trindade.app.contract.models.SalidaDispatchRelease(movementId = id, released = true))
        override suspend fun recordErpResult(id: Int, body: SalidaErpResultRequest): Response<SalidaErpResultResponse> =
            Response.success(null)
        override suspend fun photos(id: Int): Response<PhotosResponse> = Response.success(null)
        override suspend fun uploadPhoto(id: Int, file: MultipartBody.Part): Response<SalidaPhotoResponse> =
            Response.success(null)
        override suspend fun deleteMovement(movementId: Int, adminOverride: String?, overrideReason: String?): Response<Unit> = Response.success(Unit)
        override suspend fun deletePhoto(photoId: Int): Response<Unit> = Response.success(Unit)
    }

    private object NoopMirror : AeroMirrorPort {
        override suspend fun saveRawMovements(
            attemptId: String,
            rawResult: kotlinx.serialization.json.JsonElement,
        ) = com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved())

        override suspend fun log(request: AeroAuditLogRequest) = Unit
    }

    private class DummySettings : AeroSettingsPort {
        override fun load(): AeroSettings = AeroSettings(wsUrl = "http://127.0.0.1:9/api", username = "w", password = "p")
        override fun save(settings: AeroSettings) = Unit
        override fun isConfigured(): Boolean = true
        override fun syncedAt(date: String): String? = null
        override fun markSynced(date: String, at: String) = Unit
    }

    private class DummyOutbox : SalidaOutboxPort {
        override fun save(outbox: SalidaOutbox) = Unit
        override fun load(): SalidaOutbox? = null
        override fun clear() = Unit
        override fun advance(outbox: SalidaOutbox): SalidaOutbox? = null
    }

    private inner class FakeBatchRepository : SalidaRepository(
        api = StubSalidaApi(),
        erpClient = AeroErpClient(NetworkModule.provideJson()),
        settings = DummySettings(),
        outbox = DummyOutbox(),
        audit = SalidaAudit(NoopMirror),
        photoClient = null,
    ) {
        var sendGate: CompletableDeferred<Unit>? = null
        val pendingIds = mutableSetOf<Int>()
        var deleteResult: SalidaDeleteOutcome = SalidaDeleteOutcome.Deleted

        override suspend fun deleteMovement(
            movementId: Int,
            override: com.trindade.app.network.ErpLockOverride?,
        ): SalidaDeleteOutcome = deleteResult

        override suspend fun catalog(): List<SalidaCatalog.Product> = SalidaCatalog.products
        override suspend fun day(date: String): List<SalidaCreateResponseMovement> = emptyList()
        override suspend fun history(): List<SalidaHistoryResponseDaysInner> = emptyList()

        override suspend fun create(selection: SalidaSelection): Result<SalidaCreateResponseMovement> =
            Result.success(
                movement(
                    id = 91,
                    status = null,
                    codes = selection.lines.map { it.code },
                ),
            )

        override suspend fun sendToErp(
            movement: SalidaCreateResponseMovement,
            username: String?,
            onProgress: (SalidaTripProgress) -> Unit,
        ): SalidaErpOutcome {
            sendGate?.await()
            return SalidaErpOutcome.Complete(movement.items.size)
        }

        override fun hasPendingOutbox(movementId: Int): Boolean = movementId in pendingIds
    }

    private val createdVms = mutableListOf<SalidaViewModel>()

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        runBlocking {
            createdVms.forEach { it.viewModelScope.coroutineContext[Job]?.cancelAndJoin() }
        }
        createdVms.clear()
        Dispatchers.resetMain()
    }

    @Test
    fun `confirmLaunch keeps multi-item timeout alive past single-item 25s floor`() = runTest {
        val repo = FakeBatchRepository()
        val gate = CompletableDeferred<Unit>()
        repo.sendGate = gate
        val vm = SalidaViewModel(repo).also { createdVms += it }
        advanceUntilIdle()

        vm.setQuantity("1357", "2")
        vm.setQuantity("1356", "2")
        vm.setQuantity("1355", "2")
        vm.setQuantity("1358", "2")
        vm.requestLaunch()
        vm.confirmLaunch("wilkin")
        testScheduler.runCurrent()

        testScheduler.advanceTimeBy(ERP_DISPATCH_TIMEOUT_MS + 2_000L)
        testScheduler.runCurrent()
        gate.complete(Unit)
        advanceUntilIdle()

        val notice = vm.state.value.notice
        // The write completed past the single-item floor; this test wires no dispatcher, so the
        // auto-read is reported as failed instead of claiming reconciliation.
        assertTrue("Multi-item batch must not time out at 25s: ${notice?.message}", notice?.isError == true)
        assertEquals(R.string.salida_erp_auto_failed, notice?.localizedMessage?.resId)
        assertTrue(notice?.localizedMessage?.args?.firstOrNull().toString().contains("PRODUCT 1357"))
    }

    @Test
    fun `isPending treats partial movement with server-known sendable items as resendable`() = runTest {
        val repo = FakeBatchRepository()
        val vm = SalidaViewModel(repo).also { createdVms += it }
        advanceUntilIdle()

        val partial = movement(id = 77, status = SalidaMovementErp.Status.partial, codes = listOf("1357", "1356"))
        // El servidor dice que ningún item está bloqueado: el parcial es relanzable
        // aunque este teléfono no tenga outbox (otro teléfono pudo fallar cierto).
        assertTrue(vm.isPending(partial))

        repo.pendingIds += 77
        assertTrue(vm.isPending(partial))
        assertEquals(0, vm.pendingCount())
    }

    private fun movement(
        id: Int,
        status: SalidaMovementErp.Status?,
        codes: List<String>,
    ) = SalidaCreateResponseMovement(
        id = id,
        movementDate = "2026-11-26",
        userId = 1,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "2026-11-26T10:00:00.000Z",
        items = codes.mapIndexed { idx, code ->
            SalidaMovementItemsInner(
                id = id * 10 + idx,
                productCode = code,
                productName = "PRODUCT $code",
                block = SalidaMovementItemsInner.Block.embalagens,
                quantity = 2,
                position = idx,
            )
        },
        photos = emptyList(),
        totalUnits = codes.size * 2,
        reconciliation = SalidaMovementReconciliation(
            status = SalidaMovementReconciliation.Status.pending,
            entLans = emptyList(),
            matchedItemIds = emptyList(),
        ),
        erp = status?.let { SalidaMovementErp(status = it, message = null, sentAt = "2026-11-26T10:00:00.000Z") },

        erpUncertainItemIds = emptyList(),
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = emptyList(),
)

    @Test
    fun `isPending, pendingCount, and resendPending respect outbox, partial reconciliation, and scaled timeout`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val entries = linkedMapOf<Int, SalidaOutbox>()
        val localOutbox = object : SalidaOutboxPort {
            override fun save(outbox: SalidaOutbox) { entries[outbox.movementId] = outbox }
            override fun load(): SalidaOutbox? = entries.values.firstOrNull()
            override fun loadFor(movementId: Int): SalidaOutbox? = entries[movementId]
            override fun clear() { entries.clear() }
            override fun clearFor(movementId: Int) { entries.remove(movementId) }
            override fun advance(outbox: SalidaOutbox): SalidaOutbox? = null
        }
        val noopMirror = object : AeroMirrorPort {
            override suspend fun saveRawMovements(
            attemptId: String,
            rawResult: kotlinx.serialization.json.JsonElement,
        ): com.trindade.app.aero.AeroSnapshotSave =
                com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved())

            override suspend fun log(request: AeroAuditLogRequest) = Unit
        }
        val movPartialRec = SalidaCreateResponseMovement(
            id = 201,
            movementDate = "2026-11-26",
            userId = 1,
            username = "wilkin",
            displayName = "Wilkin",
            createdAt = "2026-11-26T10:00:00.000Z",
            items = listOf("1357", "1356").mapIndexed { idx, code ->
                SalidaMovementItemsInner(
                    id = 20100 + idx,
                    productCode = code,
                    productName = "PROD $code",
                    block = SalidaMovementItemsInner.Block.embalagens,
                    quantity = 2,
                    position = idx,
                )
            },
            photos = emptyList(),
            totalUnits = 4,
            reconciliation = SalidaMovementReconciliation(
                status = SalidaMovementReconciliation.Status.partial,
                entLans = emptyList(),
                matchedItemIds = emptyList(),
            ),
            erp = SalidaMovementErp(
                status = SalidaMovementErp.Status.partial,
                message = null,
                sentAt = "2026-11-26T10:00:00.000Z",
            ),

            erpUncertainItemIds = emptyList(),
            erpVerifiedAbsentItemIds = emptyList(),
            erpBlockedItemIds = emptyList(),
)
        val movFullRec = SalidaCreateResponseMovement(
            id = 202,
            movementDate = "2026-11-26",
            userId = 1,
            username = "wilkin",
            displayName = "Wilkin",
            createdAt = "2026-11-26T10:00:00.000Z",
            items = listOf("1355", "1358").mapIndexed { idx, code ->
                SalidaMovementItemsInner(
                    id = 20200 + idx,
                    productCode = code,
                    productName = "PROD $code",
                    block = SalidaMovementItemsInner.Block.embalagens,
                    quantity = 2,
                    position = idx,
                )
            },
            photos = emptyList(),
            totalUnits = 4,
            reconciliation = SalidaMovementReconciliation(
                status = SalidaMovementReconciliation.Status.reconciled,
                entLans = emptyList(),
                matchedItemIds = emptyList(),
            ),
            erp = SalidaMovementErp(
                status = SalidaMovementErp.Status.partial,
                message = null,
                sentAt = "2026-11-26T10:00:00.000Z",
            ),

            erpUncertainItemIds = emptyList(),
            erpVerifiedAbsentItemIds = emptyList(),
            erpBlockedItemIds = emptyList(),
)
        val repo = object : SalidaRepository(
            api = StubSalidaApi(),
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = DummySettings(),
            outbox = localOutbox,
            audit = SalidaAudit(noopMirror),
            photoClient = null,
        ) {
            var retryCalls = 0
            override suspend fun catalog() = SalidaCatalog.products
            override suspend fun day(date: String) = emptyList<SalidaCreateResponseMovement>()
            override suspend fun history() = listOf(
                SalidaHistoryResponseDaysInner(
                    date = "2026-11-26",
                    totalUnits = 8,
                    movements = listOf(movPartialRec, movFullRec),
                ),
            )
            override suspend fun retryPending(
                movement: SalidaCreateResponseMovement?,
                username: String?,
                onProgress: (SalidaTripProgress) -> Unit,
            ): SalidaErpOutcome {
                retryCalls++
                gate.await()
                return SalidaErpOutcome.Complete(2)
            }
        }
        localOutbox.save(SalidaOutbox(movementId = 201, date = "2026-11-26", itemIds = listOf(2011, 2012)))
        localOutbox.save(SalidaOutbox(movementId = 202, date = "2026-11-26", itemIds = listOf(2021)))

        val vm = SalidaViewModel(repo).also { createdVms += it }
        advanceUntilIdle()
        vm.selectHistoryDate("2026-11-26")
        advanceUntilIdle()

        val loadedPartial = vm.state.value.history.first().movements[0]
        val loadedReconciled = vm.state.value.history.first().movements[1]
        assertTrue(vm.isPending(loadedPartial))
        assertFalse(vm.isPending(loadedReconciled))
        assertEquals(1, vm.pendingCount())

        vm.resendPending(loadedPartial.copy(movementDate = SalidaViewModel.saoPauloDate()), "wilkin", false)
        testScheduler.runCurrent()
        assertEquals(1, repo.retryCalls)
        testScheduler.advanceTimeBy(ERP_DISPATCH_TIMEOUT_MS + 2_000L)
        testScheduler.runCurrent()
        gate.complete(Unit)
        advanceUntilIdle()

        // Retry completed; without a dispatcher in this test the auto-read failure is explicit.
        assertTrue(vm.state.value.notice?.isError == true)
        assertEquals(R.string.salida_erp_auto_failed, vm.state.value.notice?.localizedMessage?.resId)
    }

    @Test
    fun `absolute lock delete refusal shows the localized absolute modal and no override`() = runTest {
        val repo = FakeBatchRepository()
        repo.deleteResult = SalidaDeleteOutcome.AbsoluteLocked
        val vm = SalidaViewModel(repo).also { createdVms += it }
        advanceUntilIdle()
        val absolute = movement(80, SalidaMovementErp.Status.sent, listOf("1357")).copy(
            lock = SalidaMovementLock(SalidaMovementLock.Reason.erpMinusSent, absolute = true),
        )

        vm.requestLockedDeleteOverride(absolute, viewerIsAdmin = true)
        assertNull("Un bloqueo absoluto no abre el diálogo de desbloqueo", vm.state.value.lockedDeleteCandidate)

        vm.requestDeleteMovement(absolute)
        vm.confirmDeleteMovement()
        advanceUntilIdle()
        val state = vm.state.value
        assertTrue(state.notice?.isError == true)
        assertEquals(R.string.erp_locked_absolute_body, state.notice?.localizedMessage?.resId)
        assertNull(state.lockedDeleteCandidate)
    }

    @Test
    fun `forbidden override shows the localized modal and burns the candidate`() = runTest {
        val repo = FakeBatchRepository()
        repo.deleteResult = SalidaDeleteOutcome.OverrideForbidden
        val vm = SalidaViewModel(repo).also { createdVms += it }
        advanceUntilIdle()
        val claim = movement(81, null, listOf("1357")).copy(
            lock = SalidaMovementLock(SalidaMovementLock.Reason.claimMinusActive, absolute = false),
        )

        vm.requestLockedDeleteOverride(claim, viewerIsAdmin = true)
        vm.confirmLockedDeleteOverride("correccion de planta", viewerIsAdmin = true)
        advanceUntilIdle()
        val state = vm.state.value
        assertTrue(state.notice?.isError == true)
        assertEquals(R.string.erp_locked_override_forbidden, state.notice?.localizedMessage?.resId)
        assertNull(state.lockedDeleteCandidate)
    }
}
