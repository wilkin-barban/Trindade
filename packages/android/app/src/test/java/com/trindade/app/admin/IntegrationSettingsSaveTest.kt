package com.trindade.app.admin

import com.trindade.app.R
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroDiagnosis
import com.trindade.app.aero.AeroReachabilityPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.auth.AuthRepository
import com.trindade.app.auth.TokenStore
import com.trindade.app.contract.models.ChangePasswordRequest
import com.trindade.app.contract.models.LoginRequest
import com.trindade.app.contract.models.LoginResponse
import com.trindade.app.contract.models.LogoutRequest
import com.trindade.app.contract.models.ProfileResponse
import com.trindade.app.contract.models.RefreshRequest
import com.trindade.app.contract.models.RefreshResponse
import com.trindade.app.contract.models.RegisterRequest
import com.trindade.app.contract.models.RegisterResponse
import com.trindade.app.contract.models.SetupStatusResponse
import com.trindade.app.contract.models.UpdateProfileRequest
import com.trindade.app.massas.FakeMirrorPort
import com.trindade.app.network.AuthApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * Saving the integration answers, in the operator's language and both ways.
 *
 * The defect this covers is quiet: `isSaving` existed and was never written, so the press that configures the
 * phone for the plant ended with no signal at all -- on a screen whose only other feedback is a probe. What is
 * asserted is the sentence after the press, the flag while it happens, and that a device that cannot write says
 * so instead of showing a success it did not have.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class IntegrationSettingsSaveTest {

    private lateinit var store: RecordingStore
    private val authApi = NoAuthApi()
    private val tokenStore = NoTokenStore()
    private lateinit var viewModel: IntegrationSettingsViewModel

    /**
     * The device, in memory: `save` records, and a test can make it refuse.
     */
    private class RecordingStore(
        var stored: AeroSettings = AeroSettings(),
        var failOnSave: Boolean = false,
    ) : AeroSettingsPort {
        var saves = 0
        var clears = 0

        override fun load(): AeroSettings = stored

        override fun save(settings: AeroSettings) {
            if (failOnSave) throw IllegalStateException("keystore indisponível")
            stored = settings
            saves++
        }

        override fun isConfigured(): Boolean = stored.ready

        override fun clearCredential() {
            clears++
            stored = AeroSettings(wsUrl = stored.wsUrl)
        }

        override fun syncedAt(date: String): String? = null

        override fun markSynced(date: String, at: String) = Unit
    }

    /** Nothing here probes the plant: the save path never asks the network, and the test proves it. */
    private class NeverProbes(private val beforeDiagnose: () -> Unit) : AeroReachabilityPort {
        var calls = 0

        override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int): AeroDiagnosis {
            calls++
            beforeDiagnose()
            return AeroDiagnosis(wifiConnected = false, hostReachable = null)
        }
    }

    private val audit = FakeMirrorPort()
    private var phasesAtPreflight: List<String?> = emptyList()
    private val reachability = NeverProbes { phasesAtPreflight = audit.logs.map { it.phase } }

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        store = RecordingStore()
        reachability.calls = 0
        val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
        viewModel = IntegrationSettingsViewModel(
            store = store,
            client = AeroErpClient(json),
            reachability = reachability,
            authRepository = AuthRepository(authApi, tokenStore, json),
            audit = audit,
        )
    }

    @After
    fun tearDown() {
        viewModel.viewModelScope.cancel()
        Dispatchers.resetMain()
    }

    private fun fillIn(
        wsUrl: String = "http://192.168.25.250:1453/api",
        username: String = "WILKIN",
        password: String = "senha",
    ) {
        viewModel.setWsUrl(wsUrl)
        viewModel.setUsername(username)
        viewModel.setPassword(password)
        viewModel.setReauthPassword("trindade-password")
    }

    @Test
    fun `connection test records its request before preflight and pairs the refused result`() {
        fillIn()
        viewModel.test()

        assertEquals(listOf("requested"), phasesAtPreflight)
        assertEquals(listOf("requested", "result"), audit.logs.map { it.phase })
        assertNotNull(audit.logs.first().attemptId)
        assertEquals(audit.logs.first().attemptId, audit.logs.last().attemptId)
        assertFalse(viewModel.state.value.isTesting)
        assertTrue(viewModel.state.value.messageIsError)
    }

    @Test
    fun `saving says it saved and leaves no spinner behind`() {
        fillIn()

        viewModel.save()

        val state = viewModel.state.value
        assertFalse("el guardado ya terminó", state.isSaving)
        assertNotNull("el operario tiene que recibir una respuesta", state.message)
        assertEquals(R.string.admin_integration_saved, state.message?.resId)
        assertFalse("guardar bien no es un error", state.messageIsError)
        assertTrue("el dispositivo quedó configurado", state.isConfigured)
        assertEquals(1, store.saves)
        // The address and the credentials the form held are the ones written, not the defaults.
        assertEquals("WILKIN", store.stored.username)
        assertEquals("http://192.168.25.250:1453/api", store.stored.wsUrl)
        // Saving is not probing: the press costs the plant nothing.
        assertEquals(0, reachability.calls)
    }

    @Test
    fun `a device that refuses the write reports the failure instead of the success`() {
        fillIn()
        store.failOnSave = true

        viewModel.save()

        val state = viewModel.state.value
        assertFalse(state.isSaving)
        assertEquals(R.string.admin_integration_save_failed, state.message?.resId)
        assertTrue("un fallo se muestra como fallo", state.messageIsError)
        assertFalse("no quedó configurado", state.isConfigured)
    }

    @Test
    fun `an incomplete form is refused without writing anything`() {
        fillIn(password = "")

        viewModel.save()

        val state = viewModel.state.value
        assertEquals(R.string.admin_integration_incomplete, state.message?.resId)
        assertTrue(state.messageIsError)
        assertEquals("no se escribió nada", 0, store.saves)
    }

    @Test
    fun `a failed reauthentication writes nothing`() {
        fillIn()
        authApi.reauthSucceeds = false
        viewModel.save()
        assertEquals(0, store.saves)
        assertEquals(R.string.admin_integration_reauth_failed, viewModel.state.value.message?.resId)
        assertEquals("", viewModel.state.value.reauthPassword)
    }

    @Test
    fun `a worker configures tests and deletes only their own erp credential`() {
        tokenStore.currentRole = "Trabalhador"
        fillIn(username = "JAIME")
        viewModel.test()
        assertEquals(1, reachability.calls)
        viewModel.save()
        assertEquals(1, store.saves)
        assertEquals("JAIME", store.stored.username)
        viewModel.setReauthPassword("trindade-password")
        viewModel.deleteCredential()
        assertEquals(1, store.clears)
        assertFalse(viewModel.state.value.hasStoredPassword)
        assertEquals(R.string.admin_integration_deleted, viewModel.state.value.message?.resId)
    }

    @Test
    fun `connection test is rate limited`() {
        fillIn()
        repeat(11) { viewModel.test() }
        assertEquals(10, reachability.calls)
        assertEquals(R.string.admin_integration_test_rate_limited, viewModel.state.value.message?.resId)
    }

    @Test
    fun `the stored erp password is never loaded into the form state`() {
        store.stored = AeroSettings(
            wsUrl = "http://192.168.25.250:1453/api",
            username = "WILKIN",
            password = "stored-secret",
        )
        viewModel.load()
        assertEquals("", viewModel.state.value.password)
        assertTrue(viewModel.state.value.hasStoredPassword)
    }

    @Test
    fun `saving clears the typed secrets from state`() {
        fillIn()
        viewModel.save()
        assertEquals(1, store.saves)
        assertEquals("", viewModel.state.value.password)
        assertEquals("", viewModel.state.value.reauthPassword)
    }

    @Test
    fun `clearing the message leaves no answer behind`() {
        fillIn()
        viewModel.save()

        viewModel.clearMessage()

        assertNull(viewModel.state.value.message)
        assertFalse(viewModel.state.value.messageIsError)
    }
}

/** Unused by the save path, and present because the view model takes the repository that reads the session. */
private class NoAuthApi : AuthApi {
    var reauthSucceeds = true
    override suspend fun login(body: LoginRequest): Response<LoginResponse> = error("no se usa")
    override suspend fun refresh(body: RefreshRequest): Response<RefreshResponse> = error("no se usa")
    override suspend fun logout(body: LogoutRequest): Response<Unit> = error("no se usa")
    override suspend fun me(): Response<ProfileResponse> = error("no se usa")
    override suspend fun profile(): Response<ProfileResponse> = error("no se usa")
    override suspend fun updateProfile(body: UpdateProfileRequest): Response<ProfileResponse> = error("no se usa")
    override suspend fun changePassword(body: ChangePasswordRequest): Response<Unit> = error("no se usa")
    override suspend fun setupStatus(): Response<SetupStatusResponse> = error("no se usa")
    override suspend fun reauth(body: com.trindade.app.network.ReauthRequest): Response<Unit> =
        if (reauthSucceeds) Response.success(null)
        else Response.error(401, okhttp3.ResponseBody.create(null, "{}"))
    override suspend fun register(body: RegisterRequest): Response<RegisterResponse> = error("no se usa")
}

private class NoTokenStore : TokenStore {
    var currentRole: String? = "Administrador"
    override fun accessToken(): String = "token"
    override fun refreshToken(): String = "refresh"
    override fun role(): String? = currentRole
    override fun save(accessToken: String, refreshToken: String) = Unit
    override fun saveRole(role: String) = Unit
    override fun clear() = Unit
}
