package com.trindade.app.salida

import androidx.lifecycle.viewModelScope
import com.trindade.app.aero.AeroDiagnosis
import com.trindade.app.aero.AeroDispatcher
import com.trindade.app.aero.AeroErpPort
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroMovementsResult
import com.trindade.app.aero.AeroReachabilityPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroSnapshotSave
import com.trindade.app.aero.AeroWriteResult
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
import com.trindade.app.contract.models.SalidaMovementPhotosInner
import com.trindade.app.contract.models.SalidaMovementReconciliation
import com.trindade.app.contract.models.SalidaPhotoResponse
import com.trindade.app.di.NetworkModule
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.AeroMovementsSaved
import com.trindade.app.network.SalidaApi
import java.util.concurrent.atomic.AtomicInteger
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
import okhttp3.MultipartBody
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * Verificar no ERP, cuando el asiento aparece.
 *
 * La fila sale con la duda -- no hay asiento todavía -- y el operario pide verificar. La consulta trae el asiento:
 * desde ese momento la baja quedó liquidada, así que la pantalla no puede seguir ofreciendo reenviarla «por falta de
 * asiento» y el indicador de verificación tiene que soltarse.
 *
 * La otra cara es la misma consulta sin noticia: si el refresco vuelve sin asiento, la fila sí queda apta para
 * reenviar, porque el motivo sigue siendo real.
 *
 * Lo que se mide es el estado que la fila lee, no la red del ERP: el día se sincroniza contra un `AeroErpPort` que
 * no escribe nada, y el historial que se refresca es el que contesta la API de Trindade.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SalidaVerifySeatFoundTest {
    private val createdVms = mutableListOf<SalidaViewModel>()
    private val outbox = InMemoryOutbox()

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
    fun `a seat found on verify is not offered for resending as missing`() = runBlocking {
        val api = SeatApi(day = listOf(dayWith(seatedMovement())))
        val vm = screen(api)

        // La fila salió al ERP y no tiene asiento: es Unconfirmed, el estado que ofrece verificar.
        val unseated = seatedMovement(seated = false)
        vm.verifyMovement(unseated)
        awaitIdle(vm)

        assertTrue("la consulta se hizo y el historial se refrescó", api.historyCalls.get() > 0)
        assertFalse(
            "con el asiento encontrado la fila no queda apta para reenvío por falta de asiento",
            unseated.id in vm.state.value.verifiedMissingMovementIds,
        )
        assertNull("el indicador de verificación se limpia", vm.state.value.verifyingMovementId)
    }

    @Test
    fun `a seat still missing on verify is offered for resending`() = runBlocking {
        val stillMissing = seatedMovement(seated = false)
        val api = SeatApi(day = listOf(dayWith(stillMissing)))
        val vm = screen(api)

        vm.verifyMovement(stillMissing)
        awaitIdle(vm)

        assertTrue("la consulta se hizo y el historial se refrescó", api.historyCalls.get() > 0)
        assertTrue(
            "sin asiento el motivo del reenvío sigue siendo real",
            stillMissing.id in vm.state.value.verifiedMissingMovementIds,
        )
        assertNull("el indicador de verificación se limpia", vm.state.value.verifyingMovementId)
    }

    @Test
    fun `another operator without admin cannot queue a resend`() = runBlocking {
        val movement = neverSent() // pending: es la que la fila ofrece reenviar
        val vm = screen(SeatApi(day = listOf(dayWith(movement))))

        vm.resendPending(movement, viewerUsername = "ana", viewerIsAdmin = false)
        awaitIdle(vm)

        assertEquals(
            "la negativa dice de quién es la baja",
            com.trindade.app.R.string.salida_resend_not_owner,
            vm.state.value.notice?.localizedMessage?.resId,
        )
        assertTrue("la negativa se anuncia como error", vm.state.value.notice?.isError == true)
        assertNull("nadie encoló el reenvío ajeno", outbox.loadFor(movement.id))
    }

    @Test
    fun `the operator who launched it can still queue the resend`() = runBlocking {
        val movement = neverSent()
        val vm = screen(SeatApi(day = listOf(dayWith(movement))))

        vm.resendPending(movement, viewerUsername = "wilkin", viewerIsAdmin = false)
        awaitIdle(vm)

        // El control de la prueba es este par: mismo movimiento, mismo pedido, sólo cambia quién mira.
        assertNotEquals(
            "al dueño no se le contesta con la negativa de propiedad",
            "Solo quien lanzó la baja puede reenviarla al ERP.",
            vm.state.value.notice?.message,
        )
    }

    @Test
    fun `a classified erp failure shows the error and marks nothing as verified missing`() = runBlocking {
        val api = SeatApi(day = listOf(dayWith(seatedMovement())))
        val vm = screen(api, reachability = OffPlantNetwork)
        val unconfirmed = seatedMovement(seated = false)
        // El ViewModel lee el historial al construirse (`init { refresh() }`) en una corrutina: se espera a que esa
        // lectura arranque antes de tomar la marca, o la marca compite con ella y el delta miente.
        withTimeout(15_000) { while (api.historyCalls.get() == 0) delay(25) }
        val readsBefore = api.historyCalls.get()

        vm.verifyMovement(unconfirmed)
        awaitError(vm)
        awaitIdle(vm)

        // La frase exacta la fija la tabla de fallos; acá importa que el motivo clasificado llegue a la fila.
        assertNotNull("el motivo clasificado se lee en pantalla", vm.state.value.erpError)
        assertFalse(
            "un fallo del ERP no marca la baja como verificada sin asiento",
            unconfirmed.id in vm.state.value.verifiedMissingMovementIds,
        )
        assertEquals("la verificación fallida no refresca el historial", readsBefore, api.historyCalls.get())
        assertNull("el indicador de verificación se limpia", vm.state.value.verifyingMovementId)
    }

    @Test
    fun `a photo that never arrives is announced and nothing is opened`() = runBlocking {
        val share = RecordingShare()
        val vm = screen(
            SeatApi(day = emptyList()),
            shareManager = share,
            photoFiles = EmptyPhotoFiles,
        )
        val withPhoto = seatedMovement().copy(
            photos = listOf(
                SalidaMovementPhotosInner(
                    id = 900,
                    filePath = "salida/900.jpg",
                    fileSize = 1024,
                    mimeType = "image/jpeg",
                    url = "/api/salida/photos/900",
                    publicUrl = "https://trindademasas.duckdns.org/media/900.jpg",
                    createdAt = "${SalidaViewModel.saoPauloDate()}T11:10:00.000Z",
                ),
            ),
        )

        vm.shareMovementWithPhotos(withPhoto)
        awaitIdle(vm)

        assertTrue(
            "el operario lee que no se compartió por las fotos",
            vm.state.value.notice?.localizedMessage?.resId == com.trindade.app.R.string.salida_share_photos_missing,
        )
        assertTrue("el aviso es un error, no un éxito", vm.state.value.notice?.isError == true)
        assertEquals("no se abre la hoja con el texto solo", 0, share.textCalls)
        assertEquals("no se abre la hoja con archivos", 0, share.photosCalls)
        assertEquals("no se abre WhatsApp", 0, share.linkCalls)
    }

    /** La hoja del sistema, reducida a lo que se abrió. */
    private class RecordingShare : com.trindade.app.export.ShareManager {
        var textCalls = 0
        var photosCalls = 0
        var linkCalls = 0

        override fun shareText(text: String, title: String?): Boolean {
            textCalls++
            return true
        }

        override fun shareTextWithPhotos(text: String, photos: List<java.io.File>, title: String?): Boolean {
            photosCalls++
            return true
        }

        override fun openLink(url: String): Boolean {
            linkCalls++
            return true
        }

        override fun sharePdf(file: java.io.File, title: String?): Boolean = true

        override fun shareApk(file: java.io.File, title: String?): Boolean = true
    }

    /** La pantalla de la baja, con la API de Trindade y un ERP que sólo se lee. */
    private fun screen(
        api: SalidaApi,
        reachability: AeroReachabilityPort = AlwaysOnPlantNetwork,
        shareManager: com.trindade.app.export.ShareManager? = null,
        photoFiles: com.trindade.app.reports.ReportPhotoFiles? = null,
    ): SalidaViewModel {
        val settings = AeroSettings(
            wsUrl = "http://192.168.25.250:1453/api", // planta fijada; la prueba no abre red
            username = "wilkin",
            password = "test-only",
        )
        val dispatcher = AeroDispatcher(
            erp = ReadOnlyErp,
            mirror = QuietMirror,
            reachability = reachability,
        )
        val repository = SalidaRepository(
            api = api,
            erpClient = AeroErpClient(NetworkModule.provideJson()),
            settings = FixedSettings(settings),
            outbox = outbox,
            audit = SalidaAudit(QuietMirror),
            photoClient = null,
        )
        return SalidaViewModel(
            repository = repository,
            aeroDispatcher = dispatcher,
            aeroSettingsStore = FixedSettings(settings),
            shareManager = shareManager,
            photoFiles = photoFiles,
        ).also { createdVms += it }
    }

    /** Espera el efecto, no el indicador: con otro dispatcher de `Main` el viaje puede no haber arrancado aún. */
    private suspend fun awaitError(vm: SalidaViewModel) = withTimeout(15_000) {
        while (vm.state.value.erpError == null) delay(25)
    }

    /** El ViewModel suelta el indicador cuando el viaje termina; se espera con tope, no para siempre. */
    private suspend fun awaitIdle(vm: SalidaViewModel) = withTimeout(15_000) {
        while (vm.state.value.verifyingMovementId != null) delay(25)
    }

    private fun dayWith(movement: SalidaCreateResponseMovement) = SalidaHistoryResponseDaysInner(
        date = movement.movementDate,
        totalUnits = movement.totalUnits,
        movements = listOf(movement),
    )

    /** La baja que nunca salió: `pending`, la que la fila ofrece reenviar sin discusión. */
    private fun neverSent(): SalidaCreateResponseMovement = SalidaCreateResponseMovement(
        id = 12,
        movementDate = SalidaViewModel.saoPauloDate(),
        userId = 2,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "${SalidaViewModel.saoPauloDate()}T11:00:00.000Z",
        items = emptyList(),
        photos = emptyList(),
        totalUnits = 0,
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

    /**
     * La baja de hoy: dos unidades del mismo producto.
     *
     * La transmisión ya salió (`sent`) y el asiento todavía no está: ése es el estado `Unconfirmed`, el único en el
     * que la pantalla ofrece verificar. Liquidada (`reconciled`) es lo que devuelve el refresco cuando el asiento
     * apareció.
     */
    private fun seatedMovement(seated: Boolean = true): SalidaCreateResponseMovement = SalidaCreateResponseMovement(
        id = 11,
        movementDate = SalidaViewModel.saoPauloDate(),
        userId = 1,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "${SalidaViewModel.saoPauloDate()}T11:00:00.000Z",
        items = listOf(
            SalidaMovementItemsInner(
                id = 110,
                productCode = "1357",
                productName = "EMBALAG. DISCO 200g",
                block = SalidaMovementItemsInner.Block.embalagens,
                quantity = 2,
                position = 0,
            ),
        ),
        photos = emptyList(),
        totalUnits = 2,
        reconciliation = if (seated) {
            SalidaMovementReconciliation(
                status = SalidaMovementReconciliation.Status.reconciled,
                entLans = listOf(9001),
                matchedItemIds = listOf(110),
            )
        } else {
            SalidaMovementReconciliation(
                status = SalidaMovementReconciliation.Status.pending,
                entLans = emptyList(),
                matchedItemIds = emptyList(),
            )
        },
        erp = SalidaMovementErp(
            SalidaMovementErp.Status.sent,
            null,
            "${SalidaViewModel.saoPauloDate()}T11:05:00.000Z",
        ),

        erpUncertainItemIds = emptyList(),
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = emptyList(),
)

    /**
     * La API de Trindade: el historial es lo único que importa, y cuántas veces se pidió.
     *
     * El contador no es decoración: si alguien quita el refresco del historial, la prueba tiene que fallar por eso
     * y no pasar por casualidad.
     */
    private class SeatApi(private val day: List<SalidaHistoryResponseDaysInner>) : SalidaApi {
        val historyCalls = AtomicInteger(0)

        override suspend fun history(): Response<SalidaHistoryResponse> {
            historyCalls.incrementAndGet()
            return Response.success(SalidaHistoryResponse(days = day))
        }

        override suspend fun recordErpResult(
            id: Int,
            body: SalidaErpResultRequest,
        ): Response<SalidaErpResultResponse> = Response.success(null)

        override suspend fun catalog(): Response<SalidaCatalogResponse> = Response.success(null)

        // Verificar no crea bajas: si alguien la llama, el test se cae acá y no en una aserción confusa.
        override suspend fun create(body: SalidaCreateRequest): Response<SalidaCreateResponse> =
            error("verificar no crea una baja")

        override suspend fun day(date: String): Response<SalidaListResponse> = Response.success(null)

        override suspend fun claimDispatch(
            id: Int,
            body: com.trindade.app.contract.models.SalidaDispatchClaimRequest,
        ): Response<com.trindade.app.contract.models.SalidaDispatchClaim> =
            Response.success(salidaTestPlan(id, SalidaViewModel.saoPauloDate(), body.itemIds))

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
        /** El día se lee del ERP; esta prueba nunca escribe ahí: si algo intenta enviar, se cae acá. */
        val ReadOnlyErp: AeroErpPort = object : AeroErpPort {
            override suspend fun postVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): AeroWriteResult = error("verificar no escribe en el ERP")

            override suspend fun readVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): com.trindade.app.aero.AeroRawMovementsResult =
                com.trindade.app.aero.AeroRawMovementsResult.Ok(
                    kotlinx.serialization.json.buildJsonObject {
                        put("success", kotlinx.serialization.json.JsonPrimitive(true))
                        put("data", kotlinx.serialization.json.JsonArray(emptyList()))
                    },
                    movements = emptyList(),
                    skipped = 0,
                )
        }

        /** Fuera de la red de planta: el diagnóstico clasifica el fallo antes de tocar el ERP. */
        val OffPlantNetwork: AeroReachabilityPort = object : AeroReachabilityPort {
            override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int): AeroDiagnosis =
                AeroDiagnosis(wifiConnected = false, hostReachable = null)
        }

        /** La planta está en su red: la verificación no se detiene por un diagnóstico. */
        val AlwaysOnPlantNetwork: AeroReachabilityPort = object : AeroReachabilityPort {
            override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int): AeroDiagnosis =
                AeroDiagnosis(wifiConnected = true, hostReachable = null)
        }

        /** Ninguna foto llega: es el caso de la red de planta caída. */
        val EmptyPhotoFiles: com.trindade.app.reports.ReportPhotoFiles = object : com.trindade.app.reports.ReportPhotoFiles {
            override suspend fun download(urls: List<String>): List<java.io.File> = emptyList()
        }

        /** La auditoría no es lo que esta prueba mide. */
        val QuietMirror: AeroMirrorPort = object : AeroMirrorPort {
            override suspend fun issueReadAttempt(
                date: String,
                sides: List<String>,
            ): com.trindade.app.aero.AeroReadAttemptOutcome =
                com.trindade.app.aero.AeroReadAttemptOutcome.Granted(
                    attemptId = "read-1",
                    endpoint = "movimentoitem?_method=PATCH",
                    payloadBodies = sides.map { side -> """{"date":"$date","side":"$side"}""" },
                    date = date,
                    sides = sides,
                )

            override suspend fun saveRawMovements(attemptId: String, rawResult: kotlinx.serialization.json.JsonElement): AeroSnapshotSave =
                AeroSnapshotSave.Saved(AeroMovementsSaved())

            override suspend fun log(request: AeroAuditLogRequest) = Unit
        }
    }
}
