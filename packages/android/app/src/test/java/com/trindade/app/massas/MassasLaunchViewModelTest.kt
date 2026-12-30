package com.trindade.app.massas

import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.ui.UiText
import com.trindade.app.admin.UsersRepository
import com.trindade.app.auth.AuthRepository
import com.trindade.app.aero.AERO_DEFAULT_WS_URL
import com.trindade.app.aero.AeroDispatcher
import com.trindade.app.aero.AeroQueue
import com.trindade.app.aero.AeroQueueItem
import com.trindade.app.aero.AeroQueuePort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroTestResult
import com.trindade.app.aero.AeroWriteResult
import com.trindade.app.auth.TokenStore
import com.trindade.app.contract.models.AdminUserResponse
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.AdminUserHistoryCounts
import com.trindade.app.contract.models.AdminUsersResponse
import com.trindade.app.network.AdminApi
import com.trindade.app.network.AeroMovementsStoredDay
import com.trindade.app.network.AeroStoredMovement
import com.trindade.app.network.AuthApi
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.MassasApi
import com.trindade.app.network.MassasLaunchDayView
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

class MassasLaunchViewModelTest {

    private lateinit var server: MockWebServer
    private lateinit var viewModel: MassasLaunchViewModel
    private lateinit var massasApi: MassasApi
    private lateinit var authRepository: AuthRepository
    private lateinit var massasRepository: MassasRepository
    private lateinit var settingsPort: FakeSettingsPort
    private lateinit var queuePort: FakeQueuePort
    private lateinit var erpPort: FakeErpPort
    private lateinit var mirrorPort: FakeMirrorPort
    private lateinit var reachability: FakeReachability
    private var dispatchClaim: DispatchClaim? = null
    private val dispatchClaimIds = mutableListOf<List<Int>>()

    private class FakeTokenStore : TokenStore {
        private var access: String? = null
        private var refresh: String? = null
        private var role: String? = null

        override fun accessToken(): String? = access
        override fun refreshToken(): String? = refresh
        override fun role(): String? = role
        override fun save(accessToken: String, refreshToken: String) {
            access = accessToken
            refresh = refreshToken
        }
        override fun saveRole(role: String) {
            this.role = role
        }
        override fun clear() {
            access = null
            refresh = null
            role = null
        }
    }

    /**
     * Every view model the test built, in the order it was built.
     *
     * A test may build more than one (`testVm`, a second one for a refusal), and each starts its own scope and
     * its own poll. Cancelling only the field left the others running into the next test's dispatcher reset.
     */
    private val createdViewModels = mutableListOf<MassasLaunchViewModel>()

    @OptIn(ExperimentalCoroutinesApi::class)
    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        server = MockWebServer()
        server.start()
        val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
        val retrofit = Retrofit.Builder()
            .baseUrl(server.url("/"))
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()
        // El reclamo de despacho lo pide ahora cada envío, y estos casos encolean respuestas una por una para el
        // resto de la API: sin un despachador propio, el reclamo se comería la respuesta del día y el envío nunca
        // correría. Aquí el reclamo contesta 201 y las demás rutas siguen saliendo de la cola del test.
        val queued = okhttp3.mockwebserver.QueueDispatcher()
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse =
                if (request.path?.contains("dispatch-claims") == true) {
                    val ids = Regex("[0-9]+").findAll(request.body.readUtf8())
                        .map { it.value.toInt() }.toList()
                    val today = MassasLaunchViewModel.saopauloToday()
                    okhttp3.mockwebserver.MockResponse().setResponseCode(201).setBody(
                        """{"attemptId":"attempt-1","claimed":$ids,"renewed":[],"expiresAt":"","""" +
                            """"endpoint":"entradasitem","payloadBodies":["{\"launchIds\":$ids}"],"""" +
                            """"date":"$today","readAttemptId":"read-1","""" +
                            """"readEndpoint":"movimentoitem?_method=PATCH","readBody":"{\"_method\":\"PATCH\"}","""" +
                            """"readExpiresAt":""}""",
                    )
                } else {
                    queued.dispatch(request)
                }
        }
        massasApi = retrofit.create(MassasApi::class.java)
        val authApi = retrofit.create(AuthApi::class.java)
        val tokenStore = FakeTokenStore()
        authRepository = AuthRepository(authApi, tokenStore, json)
        massasRepository = MassasRepository(massasApi)
        settingsPort = FakeSettingsPort(AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw"))
        queuePort = FakeQueuePort()
        erpPort = FakeErpPort()
        mirrorPort = FakeMirrorPort()
        reachability = FakeReachability()
        dispatchClaim = null
        dispatchClaimIds.clear()

        viewModel = newViewModel(massasRepository)
        // Quien mira la pantalla en estos tests es un administrador: las filas pendientes que construyen son
        // suyas para operar. Los casos de permiso describen a la persona que corresponde.
        viewModel.setViewer(adminViewer)
    }

    /** Un trabajador de la planta que no lanzó las filas de estos casos. */
    private val workerViewer = com.trindade.app.contract.models.ProfileResponseUser(
        id = 17,
        username = "ana",
        displayName = "Ana",
        role = "Trabalhador",
        mustChangePassword = false,
    )

    /** El administrador de la planta: ve y opera todas las filas. */
    private val adminViewer = com.trindade.app.contract.models.ProfileResponseUser(
        id = 1,
        username = "wilkin",
        displayName = "Wilkin",
        role = "Administrador",
        mustChangePassword = false,
    )

    @OptIn(ExperimentalCoroutinesApi::class)
    @After
    fun tearDown() {
        // The view models poll on their own scopes from the moment they are constructed, and nothing clears
        // them here. A poll still in flight when the test ends resumes on `Dispatchers.Main` while the next
        // test's tearDown resets it, and kotlinx-coroutines-test answers that overlap with
        // `IllegalStateException: Dispatchers.Main is used concurrently with setting it` -- the failure this
        // class produced in CI while passing on a slower machine. Cancelling every scope first stops the
        // polling before the server it talks to goes away, so both the shutdown and the reset run alone.
        createdViewModels.forEach { it.viewModelScope.cancel() }
        createdViewModels.clear()
        server.shutdown()
        Dispatchers.resetMain()
    }

    @Test
    fun `a reconciled launch offers no edit and no delete, and refuses both if asked anyway`() = runTest {
        val settled = launch(7)
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = MassasLaunchViewModel.saopauloToday(),
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 907,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = MassasLaunchViewModel.saopauloToday(),
                    operatorName = "WILKIN",
                    movementType = "E",
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(settled), stored)
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        assertEquals(MassasRowState.RECONCILED, testVm.state.value.unifiedRows.single().state)
        assertFalse("Un lanzamiento conciliado no se edita", testVm.canEdit(settled))

        testVm.startEdit(settled)
        assertEquals(null, testVm.state.value.editingLaunchId)

        testVm.promptDelete(settled.id)
        assertEquals(null, testVm.state.value.deleteConfirmLaunchId)

        // Ni el desbloqueo administrativo se abre para un conciliado.
        testVm.requestLockedOverride(settled)
        assertEquals(null, testVm.state.value.lockedOverrideLaunchId)
    }

    @Test
    fun `a launch with a seat already in the ERP never opens the admin override`() = runTest {
        // Regla de Wilkin (21/12/2026): confirmado o conciliado por el ERP no se
        // desbloquea, ni siendo Administrador. Solo lo incierto conserva el override.
        val confirmed = launch(21).copy(erpDispatchState = "confirmed")
        val reconciledUnit = launch(22).copy(erpDispatchState = "reconciled")
        val uncertain = launch(23).copy(erpDispatchState = "uncertain")
        val repo = DayRepository(massasApi, dayWith(confirmed, reconciledUnit, uncertain))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        testVm.requestLockedOverride(confirmed)
        assertEquals(null, testVm.state.value.lockedOverrideLaunchId)

        testVm.requestLockedOverride(reconciledUnit)
        assertEquals(null, testVm.state.value.lockedOverrideLaunchId)

        testVm.requestLockedOverride(uncertain)
        assertEquals(uncertain.id, testVm.state.value.lockedOverrideLaunchId)
    }

    @Test
    fun `an imported launch never opens the admin override and offers no edit or delete`() = runTest {
        // Ampliación de Wilkin (21/12/2026): el lanzamiento importado ES el
        // asiento del ERP (`entLan`), aunque el espejo del día ya no lo traiga
        // y ninguna unidad lo confirme. Bloqueo absoluto, como el conciliado.
        val imported = launch(31).copy(entLan = 910031)
        val repo = DayRepository(massasApi, dayWith(imported))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        assertFalse("Un lanzamiento importado no se edita", testVm.canEdit(imported))

        testVm.startEdit(imported)
        assertEquals(null, testVm.state.value.editingLaunchId)

        testVm.promptDelete(imported.id)
        assertEquals(null, testVm.state.value.deleteConfirmLaunchId)

        testVm.requestLockedOverride(imported)
        assertEquals(null, testVm.state.value.lockedOverrideLaunchId)
    }

    /**
     * La tabla esconde las acciones de las filas ajenas; el view model las rechaza igual.
     *
     * Esconder no es autorizar: una composición vieja, otra pantalla o un test pueden llegar al mismo método.
     * Sin `currentUser` resuelto la cuenta no es nadie, así que el ack de otro operario no se escribe.
     */
    /**
     * La cola no pasa por la pantalla, así que el permiso viaja con el item.
     *
     * En una tablet compartida, abrir el día drenaba la producción pendiente de otro operario: el guard de la
     * fila no se aplicaba a este camino. Un item de otra cuenta espera a su dueño; uno sin dueño (escrito por una
     * versión anterior) sigue viajando, porque no hay forma de saber de quién es.
     */
    @Test
    fun `the automatic drain skips an item that belongs to another account`() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        testVm.setViewer(workerViewer)
        queuePort.write(AeroQueue(
            createdAt = System.currentTimeMillis(),
            date = MassasLaunchViewModel.saopauloToday(),
            items = listOf(
                AeroQueueItem(
                    productCode = "1045",
                    productName = "MASSA CASEIRA",
                    quantity = 10.0,
                    operatorName = "Wilkin",
                    launchIds = listOf(700),
                    date = MassasLaunchViewModel.saopauloToday(),
                    ownerUserId = 99,
                ),
            ),
        ))

        testVm.retryPendingLaunches()
        advanceUntilIdle()

        assertTrue("el item ajeno no viaja al ERP", erpPort.payloads.isEmpty())
        assertEquals("y se queda esperando a su dueño", 1, queuePort.stored?.items?.size)
    }

    @Test
    fun `the automatic drain sends an item owned by the viewer`() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        testVm.setViewer(workerViewer)
        queuePort.write(AeroQueue(
            createdAt = System.currentTimeMillis(),
            date = MassasLaunchViewModel.saopauloToday(),
            items = listOf(
                AeroQueueItem(
                    productCode = "1045",
                    productName = "MASSA CASEIRA",
                    quantity = 10.0,
                    operatorName = "Ana",
                    launchIds = listOf(701),
                    date = MassasLaunchViewModel.saopauloToday(),
                    ownerUserId = 17,
                ),
            ),
        ))

        testVm.retryPendingLaunches()
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
    }



    /**
     * La importación de un asiento tiene que llevar el asiento y el operario que escribió la tableta. Sin
     * ellos el lanzamiento queda a nombre de quien apretó el botón y no se puede conciliar con el ERP.
     */
    @Test
    fun `importing a seat sends the seat and the operator the tablet wrote`() = runTest {
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = MassasLaunchViewModel.saopauloToday(),
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35937,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = MassasLaunchViewModel.saopauloToday(),
                    operatorName = "VICTOR",
                    movementType = "E",
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(), stored)
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        val row = testVm.state.value.unifiedRows.single()
        assertEquals(MassasRowState.ERP_ONLY, row.state)
        testVm.importErpSeat(row)
        advanceUntilIdle()

        val sent = repo.lastCreate
        assertTrue("La importación no salió", sent != null)
        assertEquals(35937, sent!!.entLan)
        // Solo identidad: producto/cajas/operador los deriva el servidor del asiento.
        assertEquals(null, sent.items)
    }

    /**
     * La importación también deja su línea en el log compartido.
     *
     * No hay llamada al ERP que observar: la importación escribe en Trindade. Lo que la línea guarda es el
     * asiento que se tomó y si el backend lo aceptó, que es lo único que empareja este lanzamiento con el
     * registro de la empresa.
     */
    @Test
    fun `importing a seat leaves the seat in the shared log`() = runTest {
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = MassasLaunchViewModel.saopauloToday(),
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35937,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = MassasLaunchViewModel.saopauloToday(),
                    operatorName = "VICTOR",
                    movementType = "E",
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(), stored)
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        testVm.importErpSeat(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()

        val line = mirrorPort.logs.single { it.event == "import" }
        assertEquals("android", line.client)
        assertEquals(null, line.error)
        assertTrue(line.note!!.contains("ent_lan=35937"))
        assertTrue(line.note!!.contains("boxes=3"))
    }

    private fun newViewModel(
        repository: MassasRepository,
        usersRepository: UsersRepository? = null,
    ) = MassasLaunchViewModel(
        repository = repository,
        authRepository = authRepository,
        aeroSettingsStore = settingsPort,
        aeroQueueStore = queuePort,
        aeroDispatcher = AeroDispatcher(erpPort, mirrorPort, reachability, object : com.trindade.app.aero.AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): DispatchClaim {
                dispatchClaimIds += launchGroups.flatten()
                return dispatchClaim
                    ?: com.trindade.app.aero.AeroDispatchClaimPort.AlwaysClaimed
                        .claim(launchGroups, previousAttemptId, date)
            }
        }),
        usersRepository = usersRepository,
    ).also {
        createdViewModels += it
        it.setViewer(adminViewer)
    }

    @Test
    fun saopauloToday_matchesDateFormat() {
        val today = MassasLaunchViewModel.saopauloToday()
        assertTrue("formato YYYY-MM-DD", Regex("""\d{4}-\d{2}-\d{2}""").matches(today))
    }

    @Test
    fun onQuantityChange_handlesInputsCorrectly() {
        viewModel.onQuantityChange("1045", "5")
        assertEquals("5", viewModel.state.value.quantities["1045"])

        // Non-digits are stripped
        viewModel.onQuantityChange("1045", "5a3")
        assertEquals("53", viewModel.state.value.quantities["1045"])

        // Zero or empty removes entry
        viewModel.onQuantityChange("1045", "0")
        assertNull(viewModel.state.value.quantities["1045"])

        viewModel.onQuantityChange("1045", "10")
        viewModel.onQuantityChange("1045", "")
        assertNull(viewModel.state.value.quantities["1045"])
    }

    @Test
    fun editLifecycle_updatesState() {
        val launch = MassaIndividualLaunch(
            id = 42,
            launchDate = "2025-05-18",
            productCode = "1045",
            productName = "MASSA CASEIRA",
            boxes = 4,
            units = 40,
            userId = 1,
            username = "wilkin",
            displayName = "Wilkin",
            createdAt = "2025-05-18T10:00:00Z",
            updatedAt = "2025-05-18T10:00:00Z",
        )

        viewModel.startEdit(launch)
        assertEquals(42, viewModel.state.value.editingLaunchId)
        assertEquals("4", viewModel.state.value.editingBoxes)

        viewModel.onEditingBoxesChange("8")
        assertEquals("8", viewModel.state.value.editingBoxes)

        viewModel.cancelEdit()
        assertNull(viewModel.state.value.editingLaunchId)
        assertEquals("", viewModel.state.value.editingBoxes)
    }

    @Test
    fun deletePromptLifecycle_updatesState() {
        viewModel.promptDelete(99)
        assertEquals(99, viewModel.state.value.deleteConfirmLaunchId)

        viewModel.dismissDelete()
        assertNull(viewModel.state.value.deleteConfirmLaunchId)
    }

    /**
     * El resultado del borrado se lee en una ventana, no en un cartel dentro de la tabla.
     *
     * La tabla ya cambió cuando el servidor responde; un aviso en línea al lado se lee como parte del día. El éxito
     * y el rechazo van al mismo diálogo que el resto de las acciones de datos.
     */
    @Test
    fun `deleting a launch answers in the result dialog`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        val stored = launch(7)
        val repo = DayRepository(massasApi, dayWith(stored))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        testVm.promptDelete(7)
        testVm.deleteLaunch()
        advanceUntilIdle()

        assertEquals(R.string.massas_notice_deleted, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertNull("el borrado no deja un aviso en línea", testVm.state.value.noticeMessage)
        assertNull("ni un error en línea", testVm.state.value.errorMessage)

        testVm.dismissResultDialog()
        assertNull(testVm.state.value.resultDialogMessage)
        // La fecha del día no cambió: se recargó la misma.
        assertEquals(today, testVm.state.value.date)
    }

    @Test
    fun toggleHelpDialog_updatesState() {
        assertFalse(viewModel.state.value.showHelpDialog)
        viewModel.toggleHelpDialog(true)
        assertTrue(viewModel.state.value.showHelpDialog)
        viewModel.toggleHelpDialog(false)
        assertFalse(viewModel.state.value.showHelpDialog)
    }

    @Test
    fun getWhatsAppLink_returnsNullWhenNoDigits() {
        viewModel.onPhoneChange("")
        assertNull(viewModel.getWhatsAppLink())
        viewModel.onPhoneChange("abc")
        assertNull(viewModel.getWhatsAppLink())
    }

    @Test
    fun clearQuantities_clearsAllInputs() {
        viewModel.onQuantityChange("1045", "4")
        viewModel.onQuantityChange("1046", "2")
        assertEquals(2, viewModel.state.value.quantities.size)

        viewModel.clearQuantities()
        assertTrue(viewModel.state.value.quantities.isEmpty())
    }

    private class FakeMassasRepository(api: MassasApi) : MassasRepository(api) {
        var createLaunchResult: MassasWriteResult = MassasWriteResult.Saved(
            MassasLaunchDayView(date = "2026-10-21", totalUnits = 30, totalBoxes = 3)
        )
        var throwOnCreate = false
        var lastCreatedItems: List<com.trindade.app.network.CreateMassasLaunchItem>? = null
        var lastCreatedEntLan: Int? = null
        override suspend fun createLaunch(
            date: String,
            items: List<com.trindade.app.network.CreateMassasLaunchItem>,
            entLan: Int?,
        ): MassasWriteResult {
            if (throwOnCreate) throw IllegalStateException("unexpected create failure")
            lastCreatedItems = items
            lastCreatedEntLan = entLan
            return createLaunchResult
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_unexpectedCreateFailure_releasesButton() = runTest {
        val repo = FakeMassasRepository(massasApi).apply { throwOnCreate = true }
        val vm = newViewModel(repo)
        vm.onQuantityChange("1045", "3")
        vm.requestLaunchConfirmation()
        vm.confirmLaunch()
        testScheduler.runCurrent()
        assertFalse(vm.state.value.isSubmitting)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun submitLaunch_onSuccess_clearsQuantitiesAndSetsNotice() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "3")
        assertEquals(1, testVm.state.value.quantities.size)

        testVm.submitLaunch()
        testScheduler.runCurrent()

        assertTrue(testVm.state.value.quantities.isEmpty())
        assertFalse(testVm.state.value.isSubmitting)
        assertEquals(R.string.massas_success, testVm.state.value.noticeMessage?.resId)
        assertEquals(30, testVm.state.value.dayView?.totalUnits)
        assertEquals(1, fakeRepo.lastCreatedItems?.size)
        assertEquals("1045", fakeRepo.lastCreatedItems?.first()?.productCode)
        assertEquals(3, fakeRepo.lastCreatedItems?.first()?.boxes)
    }

    /**
     * A launch that stays on the phone must not read as a launch the plant received.
     *
     * The row is written locally and the dialog announces it; the ERP trip is a second, separate thing. Until
     * this test existed, a phone without the integration returned from the dispatch in silence and the dialog
     * kept its happy sentence, so the only difference between "the company has it" and "nobody has it" was a
     * pending column the operator had no reason to open.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_withoutIntegration_saysTheLaunchStayedOnThePhone() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        // The write produced a row, which is what gives the dispatch something to send.
        fakeRepo.createLaunchResult = MassasWriteResult.Saved(
            view = MassasLaunchDayView(date = "2026-10-21", totalUnits = 30, totalBoxes = 3),
            created = listOf(
                MassaIndividualLaunch(
                    id = 7,
                    productCode = "1045",
                    boxes = 3,
                    units = 30,
                    userId = 1,
                ),
            ),
        )
        // Configured, but without the password: the ERP cannot be reached and nothing is sent.
        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "")
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(
            R.string.massas_aero_dispatch_local_only,
            testVm.state.value.resultDialogMessage?.resId,
        )
        assertFalse("el aviso no es un éxito", testVm.state.value.resultDialogIsSuccess)
        assertTrue("el envío al ERP no salió", erpPort.payloads.isEmpty())
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_onSuccess_setsResultDialogAndClearsQuantities() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        val testVm = newViewModel(fakeRepo)

        // Setup dayView with products
        testVm.onQuantityChange("1045", "3")
        // Trigger confirmation
        testVm.requestLaunchConfirmation()
        assertTrue(testVm.state.value.showConfirmLaunchDialog)
        assertEquals(1, testVm.state.value.confirmItems.size)
        assertEquals("1045", testVm.state.value.confirmItems[0].productCode)
        assertEquals(3, testVm.state.value.confirmItems[0].boxes)

        // Dismiss test
        testVm.dismissConfirmLaunch()
        assertFalse(testVm.state.value.showConfirmLaunchDialog)
        assertTrue(testVm.state.value.confirmItems.isEmpty())

        // Re-request and confirm
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertFalse(testVm.state.value.showConfirmLaunchDialog)
        assertTrue(testVm.state.value.quantities.isEmpty())
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        // Capa 3: lo primero que el operario lee es que quedó guardado y se está enviando. El veredicto del ERP
        // lo reemplaza después; esperar el «éxito» acá era pedir el final antes de que el viaje terminara.
        assertEquals(R.string.massas_saved_sending_to_erp, testVm.state.value.resultDialogMessage?.resId)

        testVm.dismissResultDialog()
        assertNull(testVm.state.value.resultDialogMessage)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_onError_preservesQuantitiesAndSetsErrorDialog() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        fakeRepo.createLaunchResult = MassasWriteResult.Refused(400)
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "5")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        // Quantities MUST NOT be cleared on failure, so operator can retry or correct
        assertEquals("5", testVm.state.value.quantities["1045"])
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertEquals(R.string.massas_error_create_refused, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(listOf(400), testVm.state.value.resultDialogMessage?.args)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenTheDayClosedSaysWhyInsteadOfACode() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        // The backend answers in Portuguese with its code; the screen must repeat the reason, not `409`.
        fakeRepo.createLaunchResult = MassasWriteResult.Refused(
            statusCode = 409,
            errorCode = "MASSAS_HISTORY_FROZEN",
            message = "O histórico de massas é somente leitura: dias passados não podem ser alterados",
        )
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "5")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertEquals(R.string.massas_error_history_frozen, testVm.state.value.resultDialogMessage?.resId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenTheSeatBelongsToAnotherOperatorNamesTheOperator() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        fakeRepo.createLaunchResult = MassasWriteResult.Refused(
            statusCode = 403,
            errorCode = "MASSAS_FORBIDDEN",
            message = "Este lançamento pertence a outro operário",
        )
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "5")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(R.string.massas_error_forbidden, testVm.state.value.resultDialogMessage?.resId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenTheSeatWasAlreadyImportedSaysSo() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        fakeRepo.createLaunchResult = MassasWriteResult.Refused(
            statusCode = 409,
            errorCode = "MASSAS_ALREADY_IMPORTED",
            message = "Este lançamento do ERP já foi importado",
        )
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "5")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(R.string.massas_error_already_imported, testVm.state.value.resultDialogMessage?.resId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenTheCodeIsUnknownKeepsTheServersTranslatedSentence() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        // A code this build does not know yet, with the sentence the backend already wrote in Portuguese.
        fakeRepo.createLaunchResult = MassasWriteResult.Refused(
            statusCode = 400,
            errorCode = "MASSAS_SOMETHING_NEW",
            message = "Não foi possível registrar o lançamento",
        )
        val testVm = newViewModel(fakeRepo)

        testVm.onQuantityChange("1045", "5")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals("Não foi possível registrar o lançamento", testVm.state.value.resultDialogMessage?.literal)
    }

    @Test
    fun `product selection is available on the day view model`() {
        assertNotNull("The product filter must be selectable", MassasLaunchViewModel::class.java.methods.firstOrNull { it.name == "selectProductCode" })
    }

    @Test
    fun selectOperator_updatesSelectedOperatorId() {
        assertNull(viewModel.state.value.selectedOperatorKey)
        viewModel.selectOperatorKey("carlos")
        assertEquals("carlos", viewModel.state.value.selectedOperatorKey)
        viewModel.selectOperatorKey(null)
        assertNull(viewModel.state.value.selectedOperatorKey)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun massasRepository_createLaunch_parses201AndRefreshesDay() = runTest {
        val testServer = MockWebServer()
        testServer.start()
        try {
            val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
            val retrofit = Retrofit.Builder()
                .baseUrl(testServer.url("/"))
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
            val api = retrofit.create(MassasApi::class.java)
            val repo = MassasRepository(api)

            testServer.enqueue(
                MockResponse()
                    .setResponseCode(201)
                    .setBody("""{"created":[{"id":10,"launch_date":"2026-10-21","product_code":"1045","boxes":3,"units":30,"user_id":1}]}""")
            )
            testServer.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"date":"2026-10-21","products":[],"launches":[],"totalBoxes":3,"totalUnits":30}""")
            )

            val result = repo.createLaunch("2026-10-21", listOf(com.trindade.app.network.CreateMassasLaunchItem("1045", 3)))
            assertTrue(result is MassasWriteResult.Saved)
            val saved = result as MassasWriteResult.Saved
            assertEquals(30, saved.view.totalUnits)

            val postRequest = testServer.takeRequest()
            assertEquals("/api/massas-launch", postRequest.path)
            assertEquals("POST", postRequest.method)
            assertTrue(postRequest.body.readUtf8().contains(""""boxes":3"""))

            val getRequest = testServer.takeRequest()
            assertEquals("/api/massas-launch?date=2026-10-21", getRequest.path)
            assertEquals("GET", getRequest.method)
        } finally {
            testServer.shutdown()
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun loadDay_withPastDate_setsReadOnlyAndForbidsModifications() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        val testVm = newViewModel(fakeRepo)
        testScheduler.runCurrent()

        // A confirmation prepared while the day was still open...
        testVm.onQuantityChange("1045", "2")
        testVm.requestLaunchConfirmation()
        assertTrue(testVm.state.value.showConfirmLaunchDialog)

        testVm.loadDay("2020-01-01")
        testScheduler.runCurrent()

        // ...and executed after the screen moved to yesterday: the POST never leaves the phone.
        testVm.confirmLaunch()
        testScheduler.runCurrent()
        assertNull("a past day must not create a launch", fakeRepo.lastCreatedItems)

        assertTrue(testVm.state.value.isReadOnly)
        assertEquals("2020-01-01", testVm.state.value.date)

        // Quantity change is ignored when isReadOnly
        testVm.onQuantityChange("1045", "5")
        assertTrue(testVm.state.value.quantities.isEmpty())

        // Launch confirmation cannot be requested when isReadOnly
        testVm.requestLaunchConfirmation()
        assertFalse(testVm.state.value.showConfirmLaunchDialog)

        // Past launch cannot be edited
        val pastLaunch = MassaIndividualLaunch(
            id = 1,
            launchDate = "2020-01-01",
            productCode = "1045",
            productName = "MASSA CASEIRA",
            boxes = 5,
            units = 50,
            userId = 1,
            username = "admin",
            displayName = "Admin",
            createdAt = "2020-01-01T10:00:00Z",
            updatedAt = "2020-01-01T10:00:00Z",
        )
        assertFalse(testVm.canEdit(pastLaunch))
        testVm.startEdit(pastLaunch)
        assertNull(testVm.state.value.editingLaunchId)

        // Delete prompt is ignored when isReadOnly
        testVm.promptDelete(1)
        assertNull(testVm.state.value.deleteConfirmLaunchId)

        // Importing a tablet seat into yesterday is a write, so a past day refuses it too
        val pastSeat = MassasUnifiedRow(
            key = "seat-35937",
            state = MassasRowState.ERP_ONLY,
            operatorName = "VICTOR",
            operatorKey = "victor",
            productCode = "1045",
            productName = "MASSA CASEIRA",
            boxes = 2,
            units = 20,
            launchIds = emptyList(),
            entLans = listOf(35937),
            importable = true,
            ownerUserId = 1,
        )
        testVm.importErpSeat(pastSeat)
        testScheduler.runCurrent()
        assertNull("a past day must not reach the API", fakeRepo.lastCreatedItems)

        // Return to today clears isReadOnly
        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()
        assertFalse(testVm.state.value.isReadOnly)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `a past day is read with the stored erp seats even when the phone has no erp credentials`() = runTest {
        // The 30th of October, as the plant lived it: seats the ERP already had and the phone in the
        // operator's hand knew nothing about. The mirror lives in Trindade's database, so opening the day has
        // to read it there -- not wait for someone to press sync, and not ask this phone for ERP credentials.
        val past = "2025-10-30"
        val repo = DayRepository(
            massasApi,
            view = dayWith(),
            stored = AeroMovementsStoredDay(
                date = past,
                movements = listOf(
                    AeroStoredMovement(
                        entLan = 35947,
                        productCode = "1045",
                        productDesc = "MASSA CASEIRA",
                        quantity = 2800.0,
                        entryDate = past,
                        operatorName = "JOAO H",
                        movementType = "M",
                        ownerUserId = 20,
                    ),
                    AeroStoredMovement(
                        entLan = 35952,
                        productCode = "1045",
                        productDesc = "MASSA CASEIRA",
                        quantity = 2450.0,
                        entryDate = past,
                        operatorName = "JEFFERSON",
                        movementType = "M",
                        ownerUserId = 21,
                    ),
                ),
                syncedAt = "2025-10-30 18:12",
            ),
        )
        settingsPort = FakeSettingsPort(AeroSettings())
        val testVm = newViewModel(repo)

        testVm.loadDay(past)
        testScheduler.runCurrent()

        assertEquals(listOf(35947, 35952), testVm.state.value.aeroMirror.map { it.entLan })
        assertEquals("2025-10-30 18:12", testVm.state.value.aeroSyncedAt)
        assertTrue(testVm.state.value.isReadOnly)
        // The backend already has the day: opening it is a read of Trindade, not a trip to the plant's ERP.
        assertEquals(0, erpPort.readDates.size)
    }

    /**
     * Una fecha rápida sin producción abre su día vacío, y ese día es de solo lectura.
     *
     * Los cinco chips son de calendario, así que muchos caen en días que la planta no produjo: el operario tiene
     * que poder entrar y ver que no hay nada, no un error ni una pantalla que no responde -- y sin poder escribir
     * en un día que ya pasó.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `a day with an anonymized launch loads and shows the snapshot name`() = runTest {
        // El día tras una exclusión definitiva: user_id null y la autoría solo en la instantánea.
        // Antes la deserialización del día entero fallaba y la pantalla no cargaba.
        val anon = launch(id = 77, userId = null, username = "Gabriel Teste", displayName = "Gabriel Teste")
        val repo = DayRepository(massasApi, view = dayWith(anon))
        val testVm = newViewModel(repo)
        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()
        val rows = testVm.state.value.unifiedRows
        assertEquals(1, rows.size)
        assertEquals("Gabriel Teste", rows[0].operatorName)
        assertNull(rows[0].ownerUserId)
        assertFalse("un anonimizado no se edita desde el cliente", testVm.canEdit(anon))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `a quick date with nothing produced opens an empty past day and refuses writes`() = runTest {
        val fakeRepo = FakeMassasRepository(massasApi)
        val testVm = newViewModel(fakeRepo)
        testScheduler.runCurrent()

        testVm.loadDay("2020-01-02")
        testScheduler.runCurrent()

        assertEquals("2020-01-02", testVm.state.value.date)
        assertTrue(testVm.state.value.isReadOnly)
        assertEquals(emptyList<MassasUnifiedRow>(), testVm.state.value.unifiedRows)
        assertNull("un día vacío no es un error", testVm.state.value.resultDialogMessage)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `switching to a day with no snapshot does not keep the previous day's erp seats`() = runTest {
        // A seat from the 29th drawn over the 30th is worse than no seat at all: the operator reads a row that
        // belongs to another morning and credits it to the wrong day. The mirror is day-scoped like everything
        // else loadDay resets -- boxes, edit state and delete prompt -- so a day with nothing stored shows nothing.
        val monday = "2025-10-29"
        val tuesday = "2025-10-30"
        val repo = DayRepository(
            massasApi,
            view = dayWith(),
            stored = AeroMovementsStoredDay(
                date = monday,
                movements = listOf(
                    AeroStoredMovement(
                        entLan = 35900,
                        productCode = "1045",
                        productDesc = "MASSA CASEIRA",
                        quantity = 900.0,
                        entryDate = monday,
                        operatorName = "VICTOR",
                        movementType = "M",
                        ownerUserId = 2,
                    ),
                ),
                syncedAt = "2025-10-29 17:40",
            ),
        )
        val testVm = newViewModel(repo)

        testVm.loadDay(monday)
        testScheduler.runCurrent()
        assertEquals(listOf(35900), testVm.state.value.aeroMirror.map { it.entLan })

        repo.stored = null
        testVm.loadDay(tuesday)
        testScheduler.runCurrent()

        assertTrue(testVm.state.value.aeroMirror.isEmpty())
    }

    /**
     * El caso que trajo esta remediación, con los números que la planta vio.
     *
     * La tableta lanzó 113 (producto 22, 8 cajas = 120 un) y 114 (producto 5000, 30 cajas = 300 un) a nombre de
     * JAIME. El ERP los registró como 36017 y 36018. La web ya los muestra conciliados; la pregunta es si este
     * estado, con este espejo, dice lo mismo.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `the two launches the plant reconciled are reconciled here too`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        val jaime = "jaime"
        val first = launch(113, boxes = 8, units = 120, username = jaime, displayName = "JAIME", productCode = "22", productName = "MASSA TOKO")
        val second = launch(114, boxes = 30, units = 300, username = jaime, displayName = "JAIME", productCode = "5000", productName = "MASSA DE PIZZA")
        val repo = DayRepository(
            massasApi,
            view = dayOf(today, listOf(first, second)),
            stored = AeroMovementsStoredDay(
                date = today,
                movements = listOf(
                    AeroStoredMovement(
                        entLan = 36017,
                        productCode = "000022",
                        productDesc = "MASSA TOKO",
                        quantity = 120.0,
                        entryDate = today,
                        operatorName = "JAIME",
                        movementType = "E",
                    ),
                    AeroStoredMovement(
                        entLan = 36018,
                        productCode = "005000",
                        productDesc = "MASSA DE PIZZA",
                        quantity = 300.0,
                        entryDate = today,
                        operatorName = "JAIME",
                        movementType = "E",
                    ),
                ),
            ),
        )
        val testVm = newViewModel(repo)
        testVm.refresh()
        testScheduler.runCurrent()

        val rows = testVm.state.value.unifiedRows
        assertEquals(
            listOf(MassasRowState.RECONCILED, MassasRowState.RECONCILED),
            rows.map { it.state },
        )
        assertEquals(setOf(113, 114), reconciledLaunchIds(rows))
        // Y con las dos filas conciliadas ninguna se ofrece para editar ni para borrar, aunque se pida igual.
        assertFalse(testVm.canEdit(first))
        assertFalse(testVm.canEdit(second))
        testVm.startEdit(first)
        assertEquals(null, testVm.state.value.editingLaunchId)
        testVm.promptDelete(114)
        assertEquals(null, testVm.state.value.deleteConfirmLaunchId)
    }

    /**
     * Reanudar la pantalla vuelve a leer el espejo, no sólo el día.
     *
     * Es el defecto reportado: el operario vuelve a la app con los asientos ya en el ERP y la fila sigue
     * ofreciendo Editar. `silentRefresh` refrescaba las cifras del día y dejaba el espejo en la lectura de la
     * mañana, así que la fila se quedaba en PENDING_ERP hasta reiniciar la app.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `coming back to the screen re-reads the mirror and settles the rows`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        val first = launch(113, boxes = 8, units = 120, username = "jaime", displayName = "JAIME", productCode = "22", productName = "MASSA TOKO")
        val second = launch(114, boxes = 30, units = 300, username = "jaime", displayName = "JAIME", productCode = "5000", productName = "MASSA DE PIZZA")
        // El espejo que este teléfono tiene al abrir: el día sin asientos todavía.
        val repo = DayRepository(
            massasApi,
            view = dayOf(today, listOf(first, second)),
            stored = AeroMovementsStoredDay(date = today, movements = emptyList()),
        )
        val testVm = newViewModel(repo)
        testVm.loadDay(today)
        testScheduler.runCurrent()
        assertEquals(
            listOf(MassasRowState.PENDING_ERP, MassasRowState.PENDING_ERP),
            testVm.state.value.unifiedRows.map { it.state },
        )

        // La planta terminó de registrarlos mientras el teléfono estaba en el bolsillo.
        repo.stored = AeroMovementsStoredDay(
            date = today,
            movements = listOf(
                AeroStoredMovement(
                    entLan = 36017,
                    productCode = "000022",
                    productDesc = "MASSA TOKO",
                    quantity = 120.0,
                    entryDate = today,
                    operatorName = "JAIME",
                    movementType = "E",
                ),
                AeroStoredMovement(
                    entLan = 36018,
                    productCode = "005000",
                    productDesc = "MASSA DE PIZZA",
                    quantity = 300.0,
                    entryDate = today,
                    operatorName = "JAIME",
                    movementType = "E",
                ),
            ),
        )

        // El polling arranca con la pantalla y no lo para nadie si la prueba falla a mitad de camino: sin el
        // finally, un rojo se convierte en un cuelgue que runTest no puede drenar.
        try {
            testVm.onScreenActive(true)
            testScheduler.runCurrent()

            assertEquals(
                listOf(MassasRowState.RECONCILED, MassasRowState.RECONCILED),
                testVm.state.value.unifiedRows.map { it.state },
            )
            assertEquals(setOf(113, 114), reconciledLaunchIds(testVm.state.value.unifiedRows))
        } finally {
            // El polling no tiene que quedar corriendo por una prueba que sólo quería una lectura.
            testVm.onScreenActive(false)
        }
    }

    /**
     * Recargar el mismo día no borra el espejo que ya estaba, y una lectura que falla conserva el último bueno.
     *
     * `loadDay` limpiaba el espejo siempre, incluso cuando la fecha pedida era la que ya estaba en pantalla: una
     * recarga sin red dejaba la mañana sin asientos y las filas volvían a ofrecer Editar. Cambiar de fecha sí
     * tiene que limpiarlo -- un asiento de ayer sobre hoy se lee como de esta mañana --, y eso ya lo fija
     * `switching to a day with no snapshot does not keep the previous day's erp seats`.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `reloading the same day keeps the mirror it already read`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        val first = launch(113, boxes = 8, units = 120, username = "jaime", displayName = "JAIME", productCode = "22", productName = "MASSA TOKO")
        val repo = DayRepository(
            massasApi,
            view = dayOf(today, listOf(first)),
            stored = AeroMovementsStoredDay(
                date = today,
                movements = listOf(
                    AeroStoredMovement(
                        entLan = 36017,
                        productCode = "000022",
                        productDesc = "MASSA TOKO",
                        quantity = 120.0,
                        entryDate = today,
                        operatorName = "JAIME",
                        movementType = "E",
                    ),
                ),
            ),
        )
        val testVm = newViewModel(repo)
        testVm.loadDay(today)
        testScheduler.runCurrent()
        assertEquals(MassasRowState.RECONCILED, testVm.state.value.unifiedRows.single().state)

        // La misma fecha, con el espejo inalcanzable: lo que ya se leyó no se tira.
        repo.stored = null
        testVm.loadDay(today)
        testScheduler.runCurrent()

        assertEquals(listOf(36017), testVm.state.value.aeroMirror.map { it.entLan })
        assertEquals(MassasRowState.RECONCILED, testVm.state.value.unifiedRows.single().state)
    }

    @Test
    fun `sending a row does not claim through the repository before dispatch`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(701)))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        testVm.sendPendingLaunch(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()

        assertEquals("the dispatcher owns the claim", 0, repo.claimCalls)
        assertEquals(listOf(listOf(701)), dispatchClaimIds)
        assertEquals(1, erpPort.payloads.size)
    }

    @Test
    fun `dispatcher refusals show their cause and are not queued for retry`() = runTest {
        for ((claim, message) in listOf(
            DispatchClaim.AlreadySent to R.string.massas_error_already_sent,
            DispatchClaim.InFlight to R.string.massas_error_in_flight,
        )) {
            dispatchClaim = claim
            val repo = DayRepository(massasApi, dayWith(launch(702)))
            val testVm = newViewModel(repo)
            testVm.refresh()
            advanceUntilIdle()
            testVm.sendPendingLaunch(testVm.state.value.unifiedRows.single())
            advanceUntilIdle()
            assertEquals(message, testVm.state.value.resultDialogMessage?.resId)
            assertTrue(erpPort.payloads.isEmpty())
            assertTrue(queuePort.stored?.items.isNullOrEmpty())
        }
    }

    @Test
    fun `unanswered claim leaves the launch queued without writing to ERP`() = runTest {
        dispatchClaim = DispatchClaim.Unknown()
        val repo = DayRepository(massasApi, dayWith(launch(703)))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()
        testVm.sendPendingLaunch(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()
        assertTrue(erpPort.payloads.isEmpty())
        assertEquals(listOf(703), queuePort.stored?.items?.single()?.launchIds)
    }

    /** A day already loaded, so a test about what happens next does not also depend on the network. */
    private class DayRepository(
        api: MassasApi,
        var view: MassasLaunchDayView?,
        var stored: com.trindade.app.network.AeroMovementsStoredDay? = null,
    ) : MassasRepository(api) {
        /** El reclamo no viaja en estos casos: la prueba mide el envío, no el contrato del endpoint. */
        var claimCalls = 0
        override suspend fun claimDispatch(
            launchGroups: List<List<Int>>,
            previousAttemptId: String?,
        ): DispatchClaim {
            claimCalls++
            return DispatchClaim.Unknown()
        }

        var created: List<MassaIndividualLaunch> = emptyList()
        var lastCreate: com.trindade.app.network.CreateMassasLaunchRequest? = null
        var createResult: MassasWriteResult? = null

        /** Lo que responde un borrado; por defecto, el día tal como está. */
        var deleteResult: MassasWriteResult? = null


        override suspend fun day(date: String): MassasLaunchDayView? = view

        override suspend fun deleteLaunch(id: Int, date: String?, override: com.trindade.app.network.ErpLockOverride?): MassasWriteResult =
            deleteResult ?: MassasWriteResult.Saved(view = view ?: MassasLaunchDayView(date = date.orEmpty()))

        override suspend fun storedAeroMovements(
            date: String,
        ): com.trindade.app.network.AeroMovementsStoredDay? = stored

        override suspend fun createLaunch(
            date: String,
            items: List<com.trindade.app.network.CreateMassasLaunchItem>,
            entLan: Int?,
        ): MassasWriteResult = com.trindade.app.network.CreateMassasLaunchRequest(
            date = date,
            entLan = entLan,
            items = if (entLan != null) null else items,
        ).also { lastCreate = it }.let { sent ->
            createResult ?: MassasWriteResult.Saved(
                view = view ?: MassasLaunchDayView(date = date),
                created = created,
            )
        }
    }

    private fun launch(
        id: Int,
        boxes: Int = 3,
        units: Int = 30,
        username: String = "wilkin",
        displayName: String = "Wilkin",
        productCode: String = "1045",
        productName: String = "MASSA CASEIRA",
        userId: Int? = 1,
    ) = MassaIndividualLaunch(
        id = id,
        launchDate = MassasLaunchViewModel.saopauloToday(),
        productCode = productCode,
        productName = productName,
        boxes = boxes,
        units = units,
        userId = userId,
        username = username,
        displayName = displayName,
        createdAt = "2025-05-18T10:00:00Z",
        updatedAt = "2025-05-18T10:00:00Z",
    )

    /** The day of this remediation's case: the two products the plant launched, each with its own box size. */
    private fun dayOf(date: String, launches: List<MassaIndividualLaunch>) = MassasLaunchDayView(
        date = date,
        products = launches
            .distinctBy { it.productCode }
            .map { launch ->
                com.trindade.app.network.MassaProductTotal(
                    code = launch.productCode,
                    name = launch.productName,
                    unitsPerBox = if (launch.boxes == 0) 1 else launch.units / launch.boxes,
                    totalBoxes = launches.filter { it.productCode == launch.productCode }.sumOf { it.boxes },
                    totalUnits = launches.filter { it.productCode == launch.productCode }.sumOf { it.units },
                )
            },
        launches = launches,
        totalBoxes = launches.sumOf { it.boxes },
        totalUnits = launches.sumOf { it.units },
    )

    private fun dayWith(vararg launches: MassaIndividualLaunch) = MassasLaunchDayView(
        date = MassasLaunchViewModel.saopauloToday(),
        products = listOf(
            com.trindade.app.network.MassaProductTotal(
                code = "1045",
                name = "MASSA CASEIRA",
                unitsPerBox = 10,
                totalBoxes = launches.sumOf { it.boxes },
                totalUnits = launches.sumOf { it.units },
            ),
        ),
        launches = launches.toList(),
        totalBoxes = launches.sumOf { it.boxes },
        totalUnits = launches.sumOf { it.units },
    )

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_sendsTheStoredRowToTheErpWithUnits() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(7, boxes = 3, units = 30))
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        // One server body, for the row the backend just created.
        assertEquals(1, erpPort.payloads.size)
        assertEquals("entradasitem", erpPort.payloads.single().endpoint)
        assertEquals(listOf(7), erpPort.payloads.single().launchIds)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
    }

    // ---- La cola de lo que la planta todavía no tiene (T23) ----

    /**
     * Lo que la planta ya registró no se vuelve a mandar.
     *
     * Es la mitad del doble asiento: entre el toque del operario y la respuesta, otra tableta —o el propio
     * teléfono, en un reintento— puede haber conciliado la fila. Si el botón ya no está y la petición sale
     * igual, la fábrica recibe dos veces la misma caja.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `un asiento ya conciliado no se reenvía`() = runTest {
        val settled = launch(3010, boxes = 3, units = 30)
        val today = MassasLaunchViewModel.saopauloToday()
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = today,
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35937,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = today,
                    operatorName = "WILKIN",
                    movementType = "E",
                ),
            ),
        )
        val testVm = newViewModel(DayRepository(massasApi, dayWith(settled), stored))
        testVm.refresh()
        advanceUntilIdle()

        val row = testVm.state.value.unifiedRows.single()
        assertEquals(MassasRowState.RECONCILED, row.state)

        testVm.sendPendingLaunch(row)
        advanceUntilIdle()

        assertEquals("ni una petición para un asiento que el ERP ya tiene", 0, erpPort.payloads.size)
        assertEquals(
            UiText.of(com.trindade.app.R.string.massas_error_reconciled),
            testVm.state.value.resultDialogMessage,
        )
        assertNull("el rechazo del envío no deja banner en línea", testVm.state.value.errorMessage)
    }

    /**
     * La respuesta del espejo pertenece al día que la pidió.
     *
     * Cambiar de fecha mientras la lectura está en vuelo dibujaba los asientos del día anterior sobre la fecha
     * nueva: el operario veía en 31/10 lo que la planta registró el 30. El día es el testigo, y una respuesta
     * que ya no es la del día en pantalla se descarta en lugar de mezclarse.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `drops the mirror answer when the day changed`() = runTest {
        val monday = "2026-10-26"
        val tuesday = "2026-10-27"
        val mondayMirror = CompletableDeferred<Unit>()
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = monday,
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35900,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = monday,
                    operatorName = "WILKIN",
                    movementType = "E",
                ),
            ),
        )
        val repo = object : MassasRepository(massasApi) {
            override suspend fun day(date: String): MassasLaunchDayView = MassasLaunchDayView(date = date)

            override suspend fun storedAeroMovements(
                date: String,
            ): com.trindade.app.network.AeroMovementsStoredDay? {
                // Monday's read hangs until the operator has already moved to Tuesday.
                if (date == monday) mondayMirror.await()
                return if (date == monday) stored else null
            }
        }
        val testVm = newViewModel(repo)

        testVm.loadDay(monday)
        testScheduler.runCurrent()
        testVm.loadDay(tuesday)
        testScheduler.runCurrent()

        mondayMirror.complete(Unit)
        testScheduler.runCurrent()

        assertEquals(tuesday, testVm.state.value.date)
        assertTrue("el espejo de ayer no se pinta sobre hoy", testVm.state.value.aeroMirror.isEmpty())
    }

    /**
     * Un pendiente de un día cerrado no se reintenta: se descarta con su línea.
     *
     * La cola conserva lo que no salió porque el próximo intento puede funcionar. Un día que el backend ya
     * cerró es lo contrario: reintentarlo es un 409 garantizado, y dejarlo ahí deja una fila pendiente que
     * ningún toque puede vaciar. Sale de la cola en la primera apertura y queda escrito por qué.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `drops a queued item the backend closed instead of retrying it`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        val yesterday = java.time.LocalDate.parse(today).minusDays(1).toString()
        queuePort = FakeQueuePort(
            AeroQueue(
                createdAt = System.currentTimeMillis(),
                date = yesterday,
                items = listOf(
                    AeroQueueItem(
                        productCode = "001045",
                        productName = "MASSA CASEIRA",
                        quantity = 30.0,
                        operatorName = "JAIME",
                        launchIds = listOf(4001),
                        date = yesterday,
                    ),
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        advanceUntilIdle()

        assertEquals("un día cerrado no viaja al ERP", 0, erpPort.payloads.size)
        assertEquals("la cola queda vacía", null, queuePort.stored)

        val line = mirrorPort.logs.single { it.note?.contains("aero_queue_rejected") == true }
        assertTrue("la línea nombra el día", line.note!!.contains("date=$yesterday"))
        assertTrue("la línea nombra el asiento", line.note!!.contains("launchIds=4001"))
        assertEquals("MASSAS_HISTORY_FROZEN", line.error)
        // El operario no ve una alarma por algo que la app resolvió sola.
        assertNull(testVm.state.value.noticeMessage)
    }

    /**
     * Un pendiente guardado sobrevive a cerrar la app.
     *
     * El teléfono quedó sin Wi-Fi de la fábrica y el operario cerró todo: al volver, la apertura del día lee la
     * cola y la reintenta sola. Sin esto, cerrar la app era la forma más silenciosa de perder el trabajo.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `al abrir el día se reintenta lo que quedó pendiente de antes`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        queuePort = FakeQueuePort(
            AeroQueue(
                createdAt = System.currentTimeMillis(),
                date = today,
                items = listOf(
                    AeroQueueItem(
                        productCode = "001045",
                        productName = "MASSA CASEIRA",
                        quantity = 30.0,
                        operatorName = "JAIME",
                        launchIds = listOf(3010),
                        date = today,
                    ),
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(launch(3010, boxes = 300, units = 3000)))
        val testVm = newViewModel(repo)
        // Un item sin dueño lo drena el Administrador: es el resto de una versión anterior y quien puede mandar
        // lo de cualquiera. La prueba declara quién mira, porque sin sesión no se drena a ciegas.
        testVm.setViewer(adminViewer)
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(listOf(3010), erpPort.payloads.single().launchIds)
        assertEquals("el pendiente ya viajó", null, queuePort.stored)
        assertTrue(testVm.state.value.noticeMessage != null)
    }

    /**
     * El pendiente se guarda antes de salir, no después de fallar.
     *
     * Un teléfono que se queda sin batería a mitad de la petición no alcanza a escribir el error. Lo que sí
     * queda escrito, porque se escribió antes, es el trabajo.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `un envío sin red deja el pendiente guardado`() = runTest {
        reachability.wifiConnected = false
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(7, boxes = 3, units = 30))
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(0, erpPort.payloads.size)
        assertEquals(listOf(7), queuePort.stored!!.items.flatMap { it.launchIds })
        // En la cola queda el trabajo, no el payload: treinta unidades de una caja de diez.
        assertEquals(30.0, queuePort.stored!!.items.single().quantity, 0.0)
        // Quien firmó la fila, no el usuario configurado del teléfono: la cola conserva al operario del asiento.
        assertEquals("Wilkin", queuePort.stored!!.items.single().operatorName)
    }

    /**
     * El envío de una fila pendiente responde en una ventana, no en un banner.
     *
     * Cuando el ERP rechaza el viaje (o no hay credenciales, o el lanzamiento ya no está en el día) la tabla de
     * abajo ya cambió: el mensaje se cierra en el diálogo de resultado que el resto de la app usa, y el botón de la
     * fila sigue disponible porque el pendiente quedó en la cola.
     */
    @Test
    fun `a refused single-row send answers in the result dialog and leaves no inline banner`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(77, boxes = 33, units = 330)))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        // La fila apunta a un lanzamiento que ya no está en el día: el envío se rechaza sin salir a la red.
        testVm.sendPendingLaunch(
            MassasUnifiedRow(
                key = "launch-999",
                state = MassasRowState.PENDING_ERP,
                operatorName = "Wilkin",
                operatorKey = "wilkin",
                productCode = "1045",
                productName = "MASSA CASEIRA",
                boxes = 33,
                units = 330,
                launchIds = listOf(999),
                entLans = emptyList(),
                importable = false,
                ownerUserId = 1,
            ),
        )
        advanceUntilIdle()

        assertEquals(
            UiText.of(com.trindade.app.R.string.massas_aero_launch_missing),
            testVm.state.value.resultDialogMessage,
        )
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertNull("nada queda escrito debajo de la tabla", testVm.state.value.errorMessage)
        assertNull(testVm.state.value.noticeMessage)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun sendPendingLaunch_signsTheSeatWithTheRowsOperator() = runTest {
        // Jaime launched from his tablet and the phone in Wilkin's hand shows the pending row: the seat the
        // plant receives must say JAIME, because that is who typed the boxes and who the company credits.
        val repo = DayRepository(massasApi, dayWith(launch(89, boxes = 280, units = 2800)))
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()

        testVm.sendPendingLaunch(
            MassasUnifiedRow(
                key = "launch-89",
                state = MassasRowState.PENDING_ERP,
                operatorName = "Jaime",
                operatorKey = "jaime",
                productCode = "1045",
                productName = "MASSA CASEIRA",
                boxes = 280,
                units = 2800,
                launchIds = listOf(89),
                entLans = emptyList(),
                importable = false,
                ownerUserId = 2,
            ),
        )
        testScheduler.runCurrent()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(listOf(89), erpPort.payloads.single().launchIds)
    }

    /**
     * El lote sigue ocupando la pantalla mientras el ERP responde.
     *
     * `confirmLaunch` liberaba `isSubmitting` antes de salir al ERP, así que la pantalla volvía a aceptar un
     * toque con el lote todavía viajando: el segundo toque reenviaba las mismas cajas. El estado tiene que
     * durar hasta que el viaje termina, no hasta que la escritura local termina.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_keepsTheScreenBusyUntilTheBatchReachesThePlant() = runTest {
        // El repositorio del día responde en memoria: el viaje al ERP es lo único que este test detiene, y
        // una recarga que dependiera de la red dejaría la corrutina viva después del gate.
        val repo = DayRepository(massasApi, dayWith(launch(7, boxes = 3, units = 30)))
        repo.created = listOf(MassaIndividualLaunch(id = 7, productCode = "1045", boxes = 3, units = 30, userId = 1))
        val gate = CompletableDeferred<Unit>()
        erpPort.entryGate = gate
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals("el lote está en vuelo", 1, erpPort.entryCalls)
        assertTrue("la pantalla no puede aceptar otro toque mientras el lote viaja", testVm.state.value.isSubmitting)

        gate.complete(Unit)
        advanceUntilIdle()

        assertFalse("el viaje terminó", testVm.state.value.isSubmitting)
    }

    /**
     * Dos envíos de la misma fila no son dos cajas.
     *
     * La fila pendiente se puede tocar dos veces, y el segundo toque salía antes de que el primero hubiera
     * liquidado la cola: el mismo `launchId` viajaba dos veces. Con la salida al ERP serializada, el segundo
     * espera y encuentra el asiento ya enviado.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun sendPendingLaunch_twice_in_flight_sendsOneSeat() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(89, boxes = 280, units = 2800)))
        val gate = CompletableDeferred<Unit>()
        erpPort.entryGate = gate
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()

        val row = MassasUnifiedRow(
            key = "launch-89",
            state = MassasRowState.PENDING_ERP,
            operatorName = "Jaime",
            operatorKey = "jaime",
            productCode = "1045",
            productName = "MASSA CASEIRA",
            boxes = 280,
            units = 2800,
            launchIds = listOf(89),
            entLans = emptyList(),
            importable = false,
            ownerUserId = 2,
        )
        testVm.sendPendingLaunch(row)
        testScheduler.runCurrent()
        assertTrue(89 in testVm.state.value.sendingLaunchIds)
        assertFalse(90 in testVm.state.value.sendingLaunchIds)
        testVm.sendPendingLaunch(row)
        testScheduler.runCurrent()

        gate.complete(Unit)
        advanceUntilIdle()

        assertEquals("una sola caja viajó al ERP", 1, erpPort.entryCalls)
        assertFalse(89 in testVm.state.value.sendingLaunchIds)
        assertTrue(89 in testVm.state.value.dispatchedLaunchIds)
        assertFalse(90 in testVm.state.value.dispatchedLaunchIds)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun sendPendingLaunch_failure_releasesRowForRetry() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(89, boxes = 3, units = 30)))
        val gate = CompletableDeferred<Unit>()
        erpPort.entryGate = gate
        erpPort.writeResults.addAll(listOf(AeroWriteResult.Failed("sin saldo", httpStatus = 200), AeroWriteResult.Ok(null)))
        val testVm = newViewModel(repo)
        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()
        val row = testVm.state.value.unifiedRows.single()

        testVm.sendPendingLaunch(row)
        testScheduler.runCurrent()
        assertTrue(89 in testVm.state.value.sendingLaunchIds)
        gate.complete(Unit)
        advanceUntilIdle()
        assertFalse(89 in testVm.state.value.sendingLaunchIds)
        assertFalse(89 in testVm.state.value.dispatchedLaunchIds)

        testVm.sendPendingLaunch(row)
        advanceUntilIdle()
        assertEquals(2, erpPort.entryCalls)
        assertTrue(89 in testVm.state.value.dispatchedLaunchIds)
    }

    /**
     * A batch is several people's work sent by one press.
     *
     * The seat the plant receives is the only record of who typed the boxes, so every item of the batch is
     * signed with its own operator rather than with whatever user the phone was configured with: a batch
     * credited entirely to the device's owner is wrong in the ERP and impossible to notice afterwards.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_signsEverySeatOfTheBatchWithItsOwnOperator() = runTest {
        val repo = DayRepository(
            massasApi,
            dayWith(
                launch(7, username = "jonas", displayName = "Jonas", userId = 7),
                launch(8, username = "jaime", displayName = "Jaime", userId = 8),
                // A worker with no display name is still that worker: the username is what is left to sign with.
                launch(9, username = "viviane", displayName = "", userId = 9),
            ),
        )
        repo.created = listOf(
            launch(7, username = "jonas", displayName = "Jonas", userId = 7),
            launch(8, username = "jaime", displayName = "Jaime", userId = 8),
            launch(9, username = "viviane", displayName = "", userId = 9),
        )
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(3, erpPort.payloads.size)
        // Dueños distintos, grupos distintos: ningún cuerpo mezcla operadores.
        assertEquals(
            listOf(listOf(7), listOf(8), listOf(9)),
            erpPort.payloads.map { it.launchIds },
        )
        // And the whole batch is reported as one outcome, in the dialog the operator is already reading.
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(3, testVm.state.value.resultDialogMessage?.args?.single())
        assertTrue(testVm.state.value.resultDialogIsSuccess)
    }

    /**
     * A batch that only half arrives says so instead of choosing one of its two truths.
     *
     * "Lançamento registrado" would hide that two rows are still pending, and "não foi possível" would deny
     * the one that did reach the plant.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenPartOfTheBatchFails_reportsTheWholeBatch() = runTest {
        val repo = DayRepository(
            massasApi,
            dayWith(
                launch(7, username = "jonas", displayName = "Jonas", userId = 7),
                launch(8, username = "jaime", displayName = "Jaime", userId = 8),
                launch(9, username = "viviane", displayName = "Viviane", userId = 9),
            ),
        )
        repo.created = listOf(
            launch(7, username = "jonas", displayName = "Jonas", userId = 7),
            launch(8, username = "jaime", displayName = "Jaime", userId = 8),
            launch(9, username = "viviane", displayName = "Viviane", userId = 9),
        )
        erpPort.writeResults.addAll(
            listOf(
                AeroWriteResult.Ok(null),
                AeroWriteResult.Failed("saldo insuficiente", httpStatus = 200),
                AeroWriteResult.Failed("sem permissão", httpStatus = 200),
            ),
        )
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        // Every item was attempted: a refusal of one row is not an excuse to skip the others.
        assertEquals(3, erpPort.payloads.size)
        assertEquals(R.string.massas_aero_batch_partial, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(listOf(1, 3, 2), testVm.state.value.resultDialogMessage?.args)
        assertFalse(testVm.state.value.resultDialogIsSuccess)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenErpRefuses_keepsTheLaunchAndPromisesAPendingRow() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(7))
        erpPort.writeResult = AeroWriteResult.Failed("saldo insuficiente", httpStatus = 200)
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        // The launch exists locally; only its dispatch failed. Saying otherwise would invite a second launch.
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        // La respuesta del ERP es su propia frase, y viaja dentro de la oración compartida de rechazo.
        assertEquals(
            R.string.aero_failure_erp_refused,
            testVm.state.value.resultDialogMessage?.resId,
        )
        assertEquals(listOf("saldo insuficiente"), testVm.state.value.resultDialogMessage?.args)
        assertEquals(
            R.string.massas_aero_pending_hint,
            testVm.state.value.noticeMessage?.resId,
        )
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_whenErpIsUnreachable_saysSoInsteadOfBlamedTheErp() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(7))
        erpPort.writeResult = AeroWriteResult.Failed(null)
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(
            R.string.aero_failure_no_answer,
            testVm.state.value.resultDialogMessage?.resId,
        )
    }



    /** Una cola fresca de hoy: los pendientes de un turno anterior, con su producto y su operario. */
    private fun queueWith(ids: List<Int>, date: String) = AeroQueue(
        createdAt = System.currentTimeMillis(),
        date = date,
        items = ids.map { id ->
            AeroQueueItem(
                productCode = "001045",
                productName = "MASSA CASEIRA",
                quantity = 30.0,
                operatorName = "JAIME",
                launchIds = listOf(id),
                date = date,
            )
        },
    )

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el reintento manual manda toda la cola, no la primera tanda`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        queuePort = FakeQueuePort(queueWith((3011..3020).toList(), today))
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        advanceUntilIdle()

        // Diez pendientes del mismo producto y dueño: un solo grupo, un solo cuerpo del servidor.
        testVm.retryPendingLaunches()
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
        assertEquals((3011..3020).toList(), erpPort.payloads.single().launchIds)
        assertEquals(null, queuePort.stored)
        assertEquals(0, testVm.state.value.queuedLaunches)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el drenaje se corta en el primer fallo y deja el resto guardado`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        queuePort = FakeQueuePort(
            AeroQueue(
                createdAt = System.currentTimeMillis(),
                date = today,
                items = (3031..3040).map { id ->
                    AeroQueueItem(
                        productCode = "10$id",
                        productName = "MASSA $id",
                        quantity = 30.0,
                        operatorName = "JAIME",
                        launchIds = listOf(id),
                        date = today,
                    )
                },
            ),
        )
        // El ERP acepta el primero y no contesta el segundo: lo que sigue no viaja a ciegas.
        erpPort.writeResults.addAll(listOf(AeroWriteResult.Ok(null), AeroWriteResult.Failed(null)))
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        testVm.setViewer(adminViewer)
        advanceUntilIdle()

        assertEquals(2, erpPort.payloads.size)
        assertEquals(9, queuePort.stored?.items?.size)
        assertEquals(9, testVm.state.value.queuedLaunches)
    }

    /**
     * Un día pasado no se sincroniza ni desde el ViewModel.
     *
     * La pantalla ya no dibuja el botón en una fecha cerrada; esto cierra la otra mitad: aunque una superficie lo
     * ofreciera, no sale una lectura al ERP ni se escribe el espejo de ayer. El pasado es el registro de lo que la
     * planta hizo.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncAeroDay_onAClosedDay_neverReachesThePlant() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.loadDay("2020-01-01")
        testScheduler.runCurrent()
        testVm.syncAeroDay()
        testScheduler.runCurrent()

        assertTrue(testVm.state.value.isReadOnly)
        assertTrue("la lectura al ERP no sale en el pasado", erpPort.readDates.isEmpty())
        assertTrue(mirrorPort.snapshots.isEmpty())
        assertNull("y no hay respuesta que dar", testVm.state.value.resultDialogMessage)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncAeroDay_whenThePlantDoesNotAnswer_keepsThePreviousSnapshot() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        erpPort.movementsResult = com.trindade.app.aero.AeroMovementsResult.Failed(null)
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.syncAeroDay()
        testScheduler.runCurrent()

        assertEquals(R.string.aero_failure_no_answer, testVm.state.value.resultDialogMessage?.resId)
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        // Nothing was stored: an empty snapshot reads as "the plant produced nothing today".
        assertTrue(mirrorPort.snapshots.isEmpty())
        assertNull(settingsPort.syncedAt(testVm.state.value.date))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncAeroDay_whenThePlantAnswers_storesTheDayAndRemembersWhen() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        erpPort.movementsResult = com.trindade.app.aero.AeroMovementsResult.Ok(emptyList(), skipped = 0)
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.syncAeroDay()
        testScheduler.runCurrent()

        assertEquals(1, mirrorPort.snapshots.size)
        // The answer is the dialog the operator closes, not a sentence under a card: the module's banners sit
        // above a column taller than a phone screen, and the header's action is at the top of it.
        assertEquals(R.string.massas_aero_sync_done, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertNotNull(settingsPort.syncedAt(testVm.state.value.date))
    }

    /**
     * The press is what says the bridge was never configured.
     *
     * A disabled button over a sentence nobody has read is the same experience as one that does nothing, so
     * the action stays enabled and the reason it cannot run is the answer to the press.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncAeroDay_whenTheBridgeHasNoSettings_saysSoInTheResultDialog() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        settingsPort.settings = com.trindade.app.aero.AeroSettings()
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        testVm.syncAeroDay()
        testScheduler.runCurrent()

        assertEquals(R.string.massas_aero_not_configured, testVm.state.value.resultDialogMessage?.resId)
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertNull(testVm.state.value.errorMessage)
    }

    /**
     * El incidente que esta remediación cierra: la senha se configura con la app abierta.
     *
     * El view model nacía con una fotografía de los ajustes y ningún camino la releía, así que el envío, la
     * sincronización, la verificación y el drenaje contestaban «no configurado» hasta que el proceso moría.
     * Cada camino lee ahora el almacén al empezar: estos casos nacen sin credencial, la guardan «en
     * Administración» -- el almacén cambia y la app no se cierra -- y el camino tiene que funcionar en el
     * mismo proceso.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun sendPendingLaunch_usesTheCredentialsSavedAfterTheScreenOpened() = runTest {
        settingsPort.settings = AeroSettings()
        val repo = DayRepository(massasApi, dayWith(launch(711)))
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()
        assertFalse(testVm.state.value.aeroReady)

        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")
        testVm.sendPendingLaunch(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(R.string.massas_aero_sent, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncAeroDay_usesTheCredentialsSavedAfterTheScreenOpened() = runTest {
        settingsPort.settings = AeroSettings()
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()
        assertFalse(testVm.state.value.aeroReady)

        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")
        testVm.syncAeroDay()
        testScheduler.runCurrent()

        assertEquals(listOf(MassasLaunchViewModel.saopauloToday()), erpPort.readDates)
        assertEquals(R.string.massas_aero_sync_done, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun verifyLaunch_usesTheCredentialsSavedAfterTheScreenOpened() = runTest {
        settingsPort.settings = AeroSettings()
        val today = MassasLaunchViewModel.saopauloToday()
        val repo = DayRepository(
            massasApi,
            dayWith(launch(713)),
            stored = com.trindade.app.network.AeroMovementsStoredDay(date = today, movements = emptyList()),
        )
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")
        testVm.verifyLaunch(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()

        assertTrue(erpPort.readDates.contains(today))
        assertEquals(setOf(713), testVm.state.value.verifiedMissingLaunchIds)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun confirmLaunch_usesTheCredentialsSavedAfterTheScreenOpened() = runTest {
        settingsPort.settings = AeroSettings()
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(714, boxes = 3, units = 30))
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()

        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")
        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun retryPendingLaunches_usesTheCredentialsSavedAfterTheScreenOpened() = runTest {
        settingsPort.settings = AeroSettings()
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        val today = MassasLaunchViewModel.saopauloToday()
        queuePort.write(
            AeroQueue(
                createdAt = System.currentTimeMillis(),
                date = today,
                items = listOf(
                    AeroQueueItem(
                        productCode = "1045",
                        productName = "MASSA CASEIRA",
                        quantity = 10.0,
                        operatorName = "Wilkin",
                        launchIds = listOf(715),
                        date = today,
                        ownerUserId = 1,
                    ),
                ),
            ),
        )
        advanceUntilIdle()
        assertTrue(erpPort.payloads.isEmpty())

        settingsPort.settings = AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")
        testVm.retryPendingLaunches()
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun createOperatorFromSeat_createsUserWithRole2AndRefreshesMirror() = runTest {
        val repo = DayRepository(massasApi, dayWith())
        val createdUsers = mutableListOf<JsonObject>()
        val adminApi = object : com.trindade.app.admin.FakeAdminApi() {
            override suspend fun createUser(body: JsonObject): retrofit2.Response<AdminUserResponse> {
                createdUsers.add(body)
                val user = AdminUserResponseUser(
                    id = 42,
                    username = body["username"].toString().trim('"'),
                    displayName = body["display_name"].toString().trim('"'),
                    roleId = 2,
                    roleName = "Trabalhador",
                    isActive = 1,
                    mustChangePassword = false,
                    erpCredentialConfigured = false,
                    createdAt = "now",
                    hasHistory = false,
                    historyCounts = AdminUserHistoryCounts(0, 0, 0, 0),
                )
                return retrofit2.Response.success(AdminUserResponse(user, temporaryPassword = "TempDoServidor123"))
            }
        }
        val usersRepo = UsersRepository(adminApi)
        val testVm = newViewModel(repo, usersRepository = usersRepo)
        testScheduler.runCurrent()

        val unlinkedRow = MassasUnifiedRow(
            key = "seat-35952",
            state = MassasRowState.ERP_ONLY,
            operatorName = "JEFFERSON",
            operatorKey = "jefferson",
            productCode = "1192",
            productName = "MASSA DE PASTEL 500G",
            boxes = 1,
            units = 12,
            launchIds = emptyList(),
            entLans = listOf(35952),
            importable = true,
            ownerUserId = null,
        )

        testVm.createOperatorFromSeat(unlinkedRow)
        testScheduler.runCurrent()

        assertEquals(1, createdUsers.size)
        val created = createdUsers.first()
        assertEquals("jefferson", created["username"]?.toString()?.trim('"'))
        assertEquals("Jefferson", created["display_name"]?.toString()?.trim('"'))
        assertFalse("Create must not propose a password", created.containsKey("password"))
        assertEquals("2", created["role_id"]?.toString())
        assertEquals(R.string.massas_operator_created, testVm.state.value.noticeMessage?.resId)
        // La temporal del servidor queda para el diálogo de un solo uso, y cerrar lo limpia.
        assertEquals("TempDoServidor123", testVm.state.value.operatorTemporaryPassword)
        assertEquals("jefferson", testVm.state.value.operatorTemporaryUsername)
        assertEquals("Jefferson", testVm.state.value.operatorTemporaryDisplayName)
        testVm.dismissOperatorTemporaryPassword()
        assertNull(testVm.state.value.operatorTemporaryPassword)
        assertNull(testVm.state.value.operatorTemporaryUsername)
        assertNull(testVm.state.value.operatorTemporaryDisplayName)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun importErpSeat_whenRefusedInactive_recordsInactiveOperatorAndShowsMessage() = runTest {
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = MassasLaunchViewModel.saopauloToday(),
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35953,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 20.0,
                    entryDate = MassasLaunchViewModel.saopauloToday(),
                    operatorName = "INATIVO",
                    movementType = "E",
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(), stored)
        repo.createResult = MassasWriteResult.Refused(409, "MASSAS_OPERATOR_INACTIVE", "Operador inativo")
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        val row = testVm.state.value.unifiedRows.first { it.operatorName == "INATIVO" }

        testVm.importErpSeat(row)
        advanceUntilIdle()

        assertTrue(testVm.state.value.inactiveOperators.contains("INATIVO"))
        // El rechazo de la importación se dice en la ventana, no en un cartel sobre la tabla.
        assertEquals(
            R.string.massas_error_operator_inactive,
            testVm.state.value.resultDialogMessage?.resId,
        )
        assertEquals(false, testVm.state.value.resultDialogIsSuccess)
        assertEquals(null, testVm.state.value.errorMessage)
        assertEquals(null, testVm.state.value.noticeMessage)
    }

    /**
     * Una importación exitosa responde en la ventana, y no deja aviso en línea.
     *
     * La fila de la que salió el toque cambia de estado debajo -- deja de ofrecer Importar --, así que un cartel
     * dentro de la tabla se lee como parte de ella y no como la respuesta de la acción. La frase es la misma que
     * antes: lo que cambia es dónde se dice.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `importing a seat answers in the result dialog and leaves no inline notice`() = runTest {
        val stored = com.trindade.app.network.AeroMovementsStoredDay(
            date = MassasLaunchViewModel.saopauloToday(),
            movements = listOf(
                com.trindade.app.network.AeroStoredMovement(
                    entLan = 35937,
                    productCode = "1045",
                    productDesc = "MASSA CASEIRA",
                    quantity = 30.0,
                    entryDate = MassasLaunchViewModel.saopauloToday(),
                    operatorName = "VICTOR",
                    movementType = "E",
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(), stored)
        val testVm = newViewModel(repo)
        testVm.refresh()
        advanceUntilIdle()

        testVm.importErpSeat(testVm.state.value.unifiedRows.single())
        advanceUntilIdle()

        assertEquals(R.string.massas_aero_imported, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(true, testVm.state.value.resultDialogIsSuccess)
        assertEquals("un aviso en línea sobre la tabla no es la respuesta", null, testVm.state.value.noticeMessage)
        assertEquals(null, testVm.state.value.errorMessage)
    }

    // ---- La lectura del día después de lanzar (auto-conciliación) ----

    private fun seat(
        entLan: Int,
        quantity: Double = 30.0,
        productCode: String = "1045",
        operatorName: String = "Wilkin",
        date: String = MassasLaunchViewModel.saopauloToday(),
    ) = com.trindade.app.aero.AeroErpMovement(
        entLan = entLan,
        productCode = productCode,
        productDesc = "MASSA CASEIRA",
        quantity = quantity,
        entryDate = date,
        operatorName = operatorName,
        movementType = "E",
        ownerUserId = null,
        ownerStatus = null,
    )

    /**
     * Un lote de tres productos es una lectura del día, no tres.
     *
     * El envío ya dejó las tres filas en la planta; lo que faltaba era preguntar una vez por el asiento que
     * la planta publicó, para que la tabla deje de mostrarlas como pendientes sin que nadie toque el botón.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el lote termina con una sola lectura del dia`() = runTest {
        val repo = DayRepository(
            massasApi,
            dayWith(
                launch(7, username = "jonas", displayName = "Jonas", userId = 7),
                launch(8, username = "jaime", displayName = "Jaime", userId = 8),
                launch(9, username = "viviane", displayName = "Viviane", userId = 9),
            ),
        )
        repo.created = listOf(
            launch(7, username = "jonas", displayName = "Jonas", userId = 7),
            launch(8, username = "jaime", displayName = "Jaime", userId = 8),
            launch(9, username = "viviane", displayName = "Viviane", userId = 9),
        )
        erpPort.movementsResult =
            com.trindade.app.aero.AeroMovementsResult.Ok(listOf(seat(500)), skipped = 0)
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(3, erpPort.payloads.size)
        // Una sola auto-lectura con el read-attempt del plan, sin segunda lectura del día.
        assertEquals(listOf("E"), erpPort.readDates)
        assertEquals(1, mirrorPort.snapshots.size)
        assertTrue(mirrorPort.snapshots.single().first.startsWith("always-read-"))
        assertNotNull(settingsPort.syncedAt(MassasLaunchViewModel.saopauloToday()))
    }

    /**
     * El operario primero sabe si su trabajo salió; la lectura no le cambia la respuesta por otra.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el veredicto del lote sigue en el dialogo despues de leer`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(7)))
        repo.created = listOf(launch(7))
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(1, erpPort.readDates.size)
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertNull(testVm.state.value.noticeMessage)
    }

    /**
     * Sin envíos no hay asiento nuevo que buscar: la lectura sería una petición que no responde a nada.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `un lote sin envios no lee`() = runTest {
        reachability.wifiConnected = false
        val repo = DayRepository(massasApi, dayWith())
        repo.created = listOf(launch(7))
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(0, erpPort.payloads.size)
        assertTrue(erpPort.readDates.isEmpty())
    }

    /**
     * La planta recibió el envío y la lectura falló: el lanzamiento está hecho, y lo que falta se dice.
     *
     * Decir que el lanzamiento falló sería invitar a un segundo envío que duplica la caja; callarse dejaría la
     * fila pendiente sin explicación.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `un fallo de lectura deja el lanzamiento hecho y el motivo visible`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(7)))
        repo.created = listOf(launch(7))
        erpPort.movementsResult = com.trindade.app.aero.AeroMovementsResult.Failed(null)
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(0, mirrorPort.snapshots.size)
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertEquals(R.string.aero_failure_no_answer, testVm.state.value.noticeMessage?.resId)
    }

    /**
     * Mientras la lectura automática viaja, el botón no abre una segunda.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el boton durante la lectura automatica no dispara otra`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(7)))
        repo.created = listOf(launch(7))
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        erpPort.readGate = gate
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(1, erpPort.readDates.size)
        // El camino automático no muestra el indicador: no hay un botón esperando.
        assertFalse(testVm.state.value.isSyncingAero)
        testVm.syncAeroDay()
        testScheduler.runCurrent()
        assertEquals(1, erpPort.readDates.size)
        // El veredicto del lote llega con la auto-lectura; mientras tanto el diálogo dice que viaja.
        assertEquals(R.string.massas_saved_sending_to_erp, testVm.state.value.resultDialogMessage?.resId)

        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, erpPort.readDates.size)
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
    }

    /**
     * La fila suelta también deja el espejo al día: es el mismo turno y el mismo asiento.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `el envio individual tambien deja el espejo al dia`() = runTest {
        val repo = DayRepository(massasApi, dayWith(launch(89, boxes = 280, units = 2800)))
        val testVm = newViewModel(repo)
        testScheduler.runCurrent()
        testVm.loadDay(MassasLaunchViewModel.saopauloToday())
        testScheduler.runCurrent()

        testVm.sendPendingLaunch(
            MassasUnifiedRow(
                key = "launch-89",
                state = MassasRowState.PENDING_ERP,
                operatorName = "Wilkin",
                operatorKey = "wilkin",
                productCode = "1045",
                productName = "MASSA CASEIRA",
                boxes = 280,
                units = 2800,
                launchIds = listOf(89),
                entLans = emptyList(),
                importable = false,
                ownerUserId = 1,
            ),
        )
        advanceUntilIdle()

        assertEquals(1, erpPort.payloads.size)
        assertEquals(1, erpPort.readDates.size)
        assertEquals(1, mirrorPort.snapshots.size)
        // El envío de la fila responde en el diálogo de resultado, con su tono de éxito.
        assertEquals(R.string.massas_aero_sent, testVm.state.value.resultDialogMessage?.resId)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertNull(testVm.state.value.noticeMessage)
    }

    /**
     * La cola lee antes de liquidar: lo que la planta ya publicó sale de la cola, no viaja de nuevo.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `la cola no reenvia lo que el espejo fresco ya tiene`() = runTest {
        val today = MassasLaunchViewModel.saopauloToday()
        queuePort = FakeQueuePort(queueWith(listOf(3010), today))
        val repo = DayRepository(massasApi, dayWith(launch(3010, boxes = 3, units = 30)))
        erpPort.movementsResult =
            com.trindade.app.aero.AeroMovementsResult.Ok(listOf(seat(500)), skipped = 0)
        // El backend guarda el día que la lectura trajo, y la relectura del espejo devuelve eso mismo.
        mirrorPort.onSave = { _, _ ->
            val movement = seat(500)
            repo.stored = com.trindade.app.network.AeroMovementsStoredDay(
                date = today,
                movements = listOf(
                    com.trindade.app.network.AeroStoredMovement(
                        entLan = movement.entLan,
                        productCode = movement.productCode,
                        productDesc = movement.productDesc,
                        quantity = movement.quantity,
                        entryDate = movement.entryDate,
                        operatorName = movement.operatorName,
                        movementType = movement.movementType,
                        ownerStatus = movement.ownerStatus,
                    ),
                ),
                syncedAt = "$today 09:00",
            )
        }
        val testVm = newViewModel(repo)
        advanceUntilIdle()

        assertEquals(0, erpPort.payloads.size)
        assertNull(queuePort.stored)
        assertEquals(listOf(today), erpPort.readDates)
        assertEquals(0, testVm.state.value.queuedLaunches)
    }

    /**
     * Una cola vencida deja su línea, no desaparece.
     *
     * El store borraba el blob y devolvía null: el teléfono leía "no hay nada pendiente" y la caja que la
     * planta nunca vio se perdía sin registro. Lo que el operario ve sigue siendo el día limpio, pero el log
     * tiene que decir qué se descartó y por qué.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `una cola vencida deja una linea de rechazo en vez de desaparecer`() = runTest {
        val yesterday = AeroQueue(
            createdAt = System.currentTimeMillis() - com.trindade.app.aero.AERO_QUEUE_TTL_MS - 60_000,
            date = "2026-11-03",
            items = listOf(
                AeroQueueItem(
                    productCode = "001045",
                    productName = "MASSA CASEIRA",
                    quantity = 30.0,
                    operatorName = "JAIME",
                    launchIds = listOf(3010),
                    date = "2026-11-03",
                ),
            ),
        )
        queuePort = FakeQueuePort(yesterday)
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        advanceUntilIdle()

        val line = mirrorPort.logs.single { it.event == "queue_rejected" }
        assertEquals("AERO_QUEUE_EXPIRED", line.error)
        assertTrue("la línea nombra el día y los asientos", line.note.orEmpty().contains("date=2026-11-03"))
        assertTrue("la línea nombra los asientos", line.note.orEmpty().contains("launchIds=3010"))
        assertNull("la cola descartada no se reenvía", queuePort.stored)
        assertEquals(0, testVm.state.value.queuedLaunches)
    }

    /**
     * La cola de un día que ya pasó no se lee: la planta no tiene nada nuevo que decir de esa fecha.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `la cola no lee un dia pasado`() = runTest {
        queuePort = FakeQueuePort(queueWith(listOf(3031), "2025-10-30"))
        val repo = DayRepository(massasApi, dayWith())
        val testVm = newViewModel(repo)
        advanceUntilIdle()

        assertTrue(erpPort.readDates.isEmpty())
        assertNull(queuePort.stored)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmLaunch pre-enqueues all created rows before dispatching and preserves them on timeout`() = runTest {
        val createdRows = listOf(
            launch(7, productCode = "1045"),
            launch(8, productCode = "1046"),
            launch(9, productCode = "1047"),
            launch(10, productCode = "1048"),
        )
        val repo = DayRepository(
            massasApi,
            dayWith(*createdRows.toTypedArray()),
        )
        repo.created = createdRows
        val gate = CompletableDeferred<Unit>()
        erpPort.entryGate = gate
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(listOf(7, 8, 9, 10), queuePort.stored?.items?.flatMap { it.launchIds })

        testScheduler.advanceTimeBy(com.trindade.app.aero.erpBatchTimeoutMs(4) + 1_000L)
        testScheduler.runCurrent()

        assertEquals(R.string.erp_uncertain_verify_first, testVm.state.value.resultDialogMessage?.resId)
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertEquals(listOf(7, 8, 9, 10), queuePort.stored?.items?.flatMap { it.launchIds })
        assertEquals(4, testVm.state.value.queuedLaunches)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmLaunch keeps multi-item timeout alive past single-item 25s limit`() = runTest {
        val createdRows = listOf(
            launch(7, productCode = "1045"),
            launch(8, productCode = "1046"),
            launch(9, productCode = "1047"),
            launch(10, productCode = "1048"),
        )
        val repo = DayRepository(
            massasApi,
            dayWith(*createdRows.toTypedArray()),
        )
        repo.created = createdRows
        val gate = CompletableDeferred<Unit>()
        erpPort.entryGate = gate
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        testScheduler.advanceTimeBy(com.trindade.app.aero.ERP_DISPATCH_TIMEOUT_MS + 2_000L)
        testScheduler.runCurrent()
        gate.complete(Unit)
        advanceUntilIdle()

        assertEquals(4, erpPort.payloads.size)
        assertTrue(testVm.state.value.resultDialogIsSuccess)
        assertEquals(R.string.massas_aero_batch_sent, testVm.state.value.resultDialogMessage?.resId)
        assertNull(queuePort.stored)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmLaunch stops remaining batch items after transport failure while keeping queue intact`() = runTest {
        val createdRows = listOf(
            launch(7, productCode = "1045"),
            launch(8, productCode = "1046"),
            launch(9, productCode = "1047"),
        )
        val repo = DayRepository(
            massasApi,
            dayWith(*createdRows.toTypedArray()),
        )
        repo.created = createdRows
        erpPort.writeResults.addAll(
            listOf(
                AeroWriteResult.Ok(null),
                AeroWriteResult.Failed(null),
            ),
        )
        val testVm = newViewModel(repo)

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(2, erpPort.payloads.size)
        assertEquals(listOf(8, 9), queuePort.stored?.items?.flatMap { it.launchIds })
        assertEquals(2, testVm.state.value.queuedLaunches)
        assertEquals(R.string.massas_aero_batch_partial, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(listOf(1, 3, 2), testVm.state.value.resultDialogMessage?.args)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmLaunch mid-batch timeout settles item 0 and keeps items 1-3 in persisted queue`() = runTest {
        val rows = listOf(
            launch(id = 7, productCode = "1045", productName = "MASSA 1045"),
            launch(id = 8, productCode = "1046", productName = "MASSA 1046"),
            launch(id = 9, productCode = "1047", productName = "MASSA 1047"),
            launch(id = 10, productCode = "1048", productName = "MASSA 1048"),
        )
        val gate = CompletableDeferred<Unit>()
        var callCount = 0
        val scriptedErp = object : com.trindade.app.aero.AeroErpPort {
            override suspend fun postVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): AeroWriteResult {
                val idx = callCount++
                return if (idx == 0) {
                    AeroWriteResult.Ok(null)
                } else {
                    gate.await()
                    AeroWriteResult.Ok(null)
                }
            }

            override suspend fun readVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): com.trindade.app.aero.AeroRawMovementsResult =
                com.trindade.app.aero.AeroRawMovementsResult.Ok(
                    kotlinx.serialization.json.buildJsonObject {
                        put("success", kotlinx.serialization.json.JsonPrimitive(true))
                    },
                    emptyList(),
                    skipped = 0,
                )
        }
        val localQueue = FakeQueuePort()
        val repo = DayRepository(massasApi, dayWith(*rows.toTypedArray())).apply { created = rows }
        val testVm = MassasLaunchViewModel(
            repository = repo,
            authRepository = authRepository,
            aeroSettingsStore = FakeSettingsPort(AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")),
            aeroQueueStore = localQueue,
            aeroDispatcher = AeroDispatcher(scriptedErp, FakeMirrorPort(), FakeReachability()),
        ).also {
            createdViewModels += it
            it.setViewer(adminViewer)
        }

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        testScheduler.runCurrent()

        assertEquals(listOf(8, 9, 10), localQueue.stored?.items?.flatMap { it.launchIds })

        testScheduler.advanceTimeBy(com.trindade.app.aero.erpBatchTimeoutMs(4) + 1_000L)
        testScheduler.runCurrent()

        assertEquals(R.string.erp_uncertain_verify_first, testVm.state.value.resultDialogMessage?.resId)
        assertFalse(testVm.state.value.resultDialogIsSuccess)
        assertEquals(listOf(8, 9, 10), localQueue.stored?.items?.flatMap { it.launchIds })
        assertEquals(3, testVm.state.value.queuedLaunches)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `confirmLaunch continues past ERP_REFUSED, settles Ok item, and breaks on transport failure keeping pre-seeded item`() = runTest {
        val rows = listOf(
            launch(id = 7, productCode = "1045", productName = "MASSA 1045"),
            launch(id = 8, productCode = "1046", productName = "MASSA 1046"),
            launch(id = 9, productCode = "1047", productName = "MASSA 1047"),
            launch(id = 10, productCode = "1048", productName = "MASSA 1048"),
        )
        val sentObservations = mutableListOf<String>()
        val scriptedErp = object : com.trindade.app.aero.AeroErpPort {
            override suspend fun postVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): AeroWriteResult {
                sentObservations += body
                return when {
                    body.contains("[99]") -> AeroWriteResult.Failed(null)
                    body.contains("[7]") -> AeroWriteResult.Failed("Saldo insuficiente", httpStatus = 200)
                    body.contains("[8]") -> AeroWriteResult.Ok(null)
                    body.contains("[9]") -> AeroWriteResult.Failed(null)
                    else -> AeroWriteResult.Ok(null)
                }
            }

            override suspend fun readVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): com.trindade.app.aero.AeroRawMovementsResult =
                com.trindade.app.aero.AeroRawMovementsResult.Ok(
                    kotlinx.serialization.json.buildJsonObject {
                        put("success", kotlinx.serialization.json.JsonPrimitive(true))
                    },
                    emptyList(),
                    skipped = 0,
                )
        }
        val localQueue = FakeQueuePort(
            AeroQueue(
                createdAt = System.currentTimeMillis(),
                date = MassasLaunchViewModel.saopauloToday(),
                items = listOf(
                    AeroQueueItem(
                        productCode = "001040",
                        productName = "FARINHA",
                        quantity = 10.0,
                        operatorName = "Wilkin",
                        launchIds = listOf(99),
                        date = MassasLaunchViewModel.saopauloToday(),
                    ),
                ),
            ),
        )
        val repo = DayRepository(massasApi, dayWith(*rows.toTypedArray())).apply { created = rows }
        val testVm = MassasLaunchViewModel(
            repository = repo,
            authRepository = authRepository,
            aeroSettingsStore = FakeSettingsPort(AeroSettings(wsUrl = AERO_DEFAULT_WS_URL, username = "WILKIN", password = "pw")),
            aeroQueueStore = localQueue,
            aeroDispatcher = AeroDispatcher(scriptedErp, FakeMirrorPort(), FakeReachability()),
        ).also {
            createdViewModels += it
            it.setViewer(adminViewer)
        }

        advanceUntilIdle()
        sentObservations.clear()

        testVm.onQuantityChange("1045", "3")
        testVm.requestLaunchConfirmation()
        testVm.confirmLaunch()
        advanceUntilIdle()

        assertEquals(3, sentObservations.size)
        assertTrue(sentObservations.none { it.contains("[10]") })
        assertEquals(listOf(99, 7, 9, 10), localQueue.stored?.items?.flatMap { it.launchIds })
        assertEquals(4, testVm.state.value.queuedLaunches)
        assertEquals(R.string.massas_aero_batch_partial, testVm.state.value.resultDialogMessage?.resId)
        assertEquals(listOf(1, 4, 3), testVm.state.value.resultDialogMessage?.args)
    }

}
