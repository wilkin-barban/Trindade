package com.trindade.app.salida

import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.contract.models.PhotosResponse
import com.trindade.app.contract.models.SalidaCatalogResponse
import com.trindade.app.contract.models.SalidaCreateRequest
import com.trindade.app.contract.models.SalidaCreateResponse
import com.trindade.app.contract.models.SalidaCreateResponseMovement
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
import com.trindade.app.ui.UiText
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * El veredicto que Trindade se niega a guardar (A1b, la mitad del teléfono).
 *
 * La API contesta `409 SALIDA_OUTSIDE_TODAY` cuando el resultado del ERP llega para un movimiento que no es del día
 * de planta. El teléfono lo tragaba con `runCatching`: el operario leía «Baja registrada y enviada al ERP» sobre un
 * veredicto que no quedó escrito. Acá se sostienen las dos caras de la regla: esa negativa se lee con su frase y sin
 * anuncio de éxito, y ningún otro fallo -- red, `5xx`, otro `409` -- se disfraza de ella.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SalidaErpVerdictOutsideTodayTest {

    private lateinit var server: MockWebServer
    private val createdVms = mutableListOf<SalidaViewModel>()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        runBlocking {
            createdVms.forEach { it.viewModelScope.coroutineContext[Job]?.cancelAndJoin() }
        }
        createdVms.clear()
        Dispatchers.resetMain()
        server.shutdown()
    }

    @Test
    fun `a 409 SALIDA_OUTSIDE_TODAY is read on screen with its sentence and never as a success`() = runBlocking {
        val vm = screen(server) { outsideToday() }

        val notice = awaitNotice(vm)

        assertEquals(
            "la negativa por fecha tiene su propia frase",
            UiText.of(R.string.salida_erp_result_outside_today),
            notice.localizedMessage,
        )
        assertTrue("el rechazo no se anuncia como éxito", notice.isError)
    }

    @Test
    fun `a network failure is not read as the plant-day refusal`() = runBlocking {
        val vm = screen(server) { throw IOException("offline") }

        val notice = awaitNotice(vm)

        assertNotEquals(UiText.of(R.string.salida_erp_result_outside_today), notice.localizedMessage)
        // La frase existe para decir «no se registró» porque el movimiento es de otro día. Con la red caída el
        // veredicto tampoco quedó guardado, pero nadie dijo que la fecha sea el problema: se nombra el registro fallido.
        assertTrue("el veredicto no quedó guardado en Trindade", notice.isError)
        assertEquals(R.string.salida_erp_result_record_failed, notice.localizedMessage?.resId)
    }

    @Test
    fun `a 5xx is not read as the plant-day refusal`() = runBlocking {
        val vm = screen(server) {
            Response.error(500, """{"error":"boom"}""".toResponseBody("application/json".toMediaType()))
        }

        val notice = awaitNotice(vm)

        assertNotEquals(UiText.of(R.string.salida_erp_result_outside_today), notice.localizedMessage)
        assertTrue("el envío salió y el veredicto no se pudo guardar", notice.isError)
        assertEquals(R.string.salida_erp_result_record_failed, notice.localizedMessage?.resId)
    }

    @Test
    fun `another 409 is not read as the plant-day refusal`() = runBlocking {
        val vm = screen(server) {
            Response.error(
                409,
                """{"error":"Este movimento já foi confirmado","code":"SALIDA_ERP_CONFIRMED"}"""
                    .toResponseBody("application/json".toMediaType()),
            )
        }

        val notice = awaitNotice(vm)

        assertNotEquals(UiText.of(R.string.salida_erp_result_outside_today), notice.localizedMessage)
        assertTrue("un 409 que no nombra la fecha no inventa la frase, pero tampoco se guarda", notice.isError)
        assertEquals(R.string.salida_erp_result_record_failed, notice.localizedMessage?.resId)
    }

    /** El cuerpo del 409, tal como lo manda el servidor: frase para leer y código para decidir. */
    private fun outsideToday(): Response<SalidaErpResultResponse> = Response.error(
        409,
        """{"error":"Movimento de outro dia: o resultado do ERP só pode ser registrado hoje.","code":"SALIDA_OUTSIDE_TODAY"}"""
            .toResponseBody("application/json".toMediaType()),
    )

    /** La pantalla de la baja, con la API de Trindade contestando lo que el caso pide para el veredicto. */
    private fun screen(
        server: MockWebServer,
        verdict: () -> Response<SalidaErpResultResponse>,
    ): SalidaViewModel {
        // El ERP recibe el documento de la baja: lo que se mide es qué hace la pantalla con el veredicto.
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        val repository = SalidaRepository(
            api = VerdictApi(verdict),
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = FixedSettings(
                AeroSettings(
                    wsUrl = server.url("/api").toString().trimEnd('/'),
                    username = "wilkin",
                    password = "secret",
                ),
            ),
            outbox = InMemoryOutbox(),
            audit = SalidaAudit(QuietMirror),
            photoClient = null,
        )
        val vm = SalidaViewModel(repository).also { createdVms += it }
        vm.setQuantity("1357", "2")
        vm.requestLaunch()
        vm.confirmLaunch("wilkin")
        return vm
    }

    /**
     * El aviso de la baja una vez que el viaje terminó.
     *
     * El ViewModel escribe el aviso cuando vuelve del ERP, así que la espera es real y con tope: un test que se
     * queda mirando un estado que nunca llega tiene que fallar por timeout, no colgarse.
     */
    /**
     * El primer aviso que **no** es el de «enviando».
     *
     * Desde la capa 3 la baja se anuncia como registrada antes de esperar al ERP: el aviso que estos casos juzgan
     * es el veredicto que lo reemplaza, no el de salida.
     */
    private suspend fun awaitNotice(vm: SalidaViewModel): SalidaNotice = withTimeout(15_000) {
        while (true) {
            val notice = vm.state.value.notice
            if (notice != null && notice.localizedMessage?.resId != R.string.salida_launch_stored_sending) return@withTimeout notice
            delay(25)
        }
        @Suppress("UNREACHABLE_CODE")
        error("sin veredicto")
    }

    /** La API de Trindade: la baja se crea y el veredicto contesta lo que el caso decidió. */
    private class VerdictApi(
        private val verdict: () -> Response<SalidaErpResultResponse>,
    ) : SalidaApi {
        override suspend fun recordErpResult(
            id: Int,
            body: SalidaErpResultRequest,
        ): Response<SalidaErpResultResponse> = verdict()

        override suspend fun catalog(): Response<SalidaCatalogResponse> = Response.success(null)

        override suspend fun create(body: SalidaCreateRequest): Response<SalidaCreateResponse> =
            Response.success(SalidaCreateResponse(movement = createdMovement()))

        override suspend fun day(date: String): Response<SalidaListResponse> = Response.success(null)

        override suspend fun history(): Response<SalidaHistoryResponse> = Response.success(null)
        override suspend fun claimDispatch(
            id: Int,
            body: com.trindade.app.contract.models.SalidaDispatchClaimRequest,
        ): Response<com.trindade.app.contract.models.SalidaDispatchClaim> =
            Response.success(salidaTestPlan(id, "2026-11-22", body.itemIds))

    override suspend fun releaseDispatch(
            id: Int,
            body: com.trindade.app.contract.models.SalidaDispatchReleaseRequest,
        ): Response<com.trindade.app.contract.models.SalidaDispatchRelease> =
        Response.success(com.trindade.app.contract.models.SalidaDispatchRelease(movementId = id, released = true))

        override suspend fun photos(id: Int): Response<PhotosResponse> = Response.success(null)

        override suspend fun uploadPhoto(id: Int, file: MultipartBody.Part): Response<SalidaPhotoResponse> =
            Response.success(null)

        override suspend fun deleteMovement(movementId: Int, adminOverride: String?, overrideReason: String?): Response<Unit> = Response.success(Unit)

        override suspend fun deletePhoto(photoId: Int): Response<Unit> = Response.success(Unit)
    }

    private class FixedSettings(private val current: AeroSettings) : AeroSettingsPort {
        override fun load(): AeroSettings = current
        override fun save(settings: AeroSettings) = Unit
        override fun isConfigured(): Boolean = current.ready
        override fun syncedAt(date: String): String? = null
        override fun markSynced(date: String, at: String) = Unit
    }

    /** La cola, en memoria: lo que se mide es el veredicto, no las preferencias de Android. */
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

    private companion object {
        /** La auditoría no es lo que este test mide. */
        val QuietMirror: AeroMirrorPort = object : AeroMirrorPort {
            override suspend fun saveRawMovements(
            attemptId: String,
            rawResult: kotlinx.serialization.json.JsonElement,
        ): com.trindade.app.aero.AeroSnapshotSave =
                com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved())

            override suspend fun log(request: AeroAuditLogRequest) = Unit
        }

        /** La baja que el servidor acaba de guardar: un producto de dos unidades. */
        fun createdMovement(): SalidaCreateResponseMovement = SalidaCreateResponseMovement(
            id = 7,
            movementDate = "2026-11-22",
            userId = 1,
            username = "wilkin",
            displayName = "Wilkin",
            createdAt = "2026-11-22T11:00:00.000Z",
            items = listOf(
                SalidaMovementItemsInner(
                    id = 70,
                    productCode = "1357",
                    productName = "EMBALAG. DISCO 200g",
                    block = SalidaMovementItemsInner.Block.embalagens,
                    quantity = 2,
                    position = 0,
                ),
            ),
            photos = emptyList(),
            totalUnits = 2,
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
    }
}
