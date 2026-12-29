package com.trindade.app.auth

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
import com.trindade.app.network.AuthApi
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * La puerta del primer acceso: la temporal no abre la app, solo abre este cambio.
 *
 * Las reglas locales se dicen sin viaje -- nueva igual a la actual, corta, confirmación distinta --
 * y el éxito olvida la sesión, porque el cambio revocó todas en el servidor y el camino que sigue
 * es entrar de nuevo con la nueva.
 */
class MustChangePasswordViewModelTest {

    @Before
    fun installMainDispatcher() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun removeMainDispatcher() {
        Dispatchers.resetMain()
    }

    private fun viewModel(
        api: FakeMustChangeApi = FakeMustChangeApi(),
        store: FakeMustChangeStore = FakeMustChangeStore(),
    ) = MustChangePasswordViewModel(AuthRepository(api, store, Json { ignoreUnknownKeys = true }))

    private fun MustChangePasswordViewModel.fill(
        current: String = "TempDoServidor123",
        new: String = "novaSenhaSegura123",
        confirm: String = new,
    ) {
        onCurrentPasswordChange(current)
        onNewPasswordChange(new)
        onConfirmPasswordChange(confirm)
    }

    @Test
    fun `new password equal to the temporary is refused locally without a call`() {
        val api = FakeMustChangeApi()
        val model = viewModel(api)
        model.fill(new = "TempDoServidor123")

        model.submit()

        assertEquals(MustChangeMessage.SameAsCurrent, model.state.value.message)
        assertEquals(0, api.changeCalls)
        assertFalse(model.state.value.done)
    }

    @Test
    fun `short new password and mismatched confirmation are refused locally`() {
        val api = FakeMustChangeApi()
        val model = viewModel(api)

        model.fill(new = "curta")
        model.submit()
        assertEquals(MustChangeMessage.TooShort, model.state.value.message)

        model.fill(new = "novaSenhaSegura123", confirm = "outraSenhaSegura123")
        model.submit()
        assertEquals(MustChangeMessage.Mismatch, model.state.value.message)
        assertEquals(0, api.changeCalls)
    }

    @Test
    fun `successful change forgets the session and clears the fields`() {
        val api = FakeMustChangeApi()
        val store = FakeMustChangeStore()
        val model = viewModel(api, store)
        model.fill()

        model.submit()

        assertEquals(1, api.changeCalls)
        assertTrue(model.state.value.done)
        assertFalse(model.state.value.submitting)
        assertEquals("", model.state.value.currentPassword)
        assertEquals("", model.state.value.newPassword)
        assertEquals("", model.state.value.confirmPassword)
        // La sesión local se olvidó: el cambio revocó todas en el servidor.
        assertNull(store.accessToken())
        assertNull(store.refreshToken())
        assertNull(store.mustChangePassword())
    }

    @Test
    fun `server refusal is repeated and the session stays at the gate`() {
        val api = FakeMustChangeApi(
            changeResult = Response.error(
                400,
                """{"error":"A senha atual está incorreta."}"""
                    .toResponseBody("application/json".toMediaType()),
            ),
        )
        val store = FakeMustChangeStore()
        val model = viewModel(api, store)
        model.fill(current = "TempErrada123456")

        model.submit()

        assertEquals(
            MustChangeMessage.FromServer("A senha atual está incorreta."),
            model.state.value.message,
        )
        assertFalse(model.state.value.done)
        assertEquals("access", store.accessToken())
    }

    @Test
    fun `unreachable server is said as unreachable, not as a refusal`() {
        val api = FakeMustChangeApi(transportFailure = IOException("offline"))
        val model = viewModel(api)
        model.fill()

        model.submit()

        assertEquals(MustChangeMessage.Unreachable, model.state.value.message)
        assertFalse(model.state.value.done)
    }

    @Test
    fun `logout closes the session instead of opening the app`() {
        val api = FakeMustChangeApi()
        val store = FakeMustChangeStore()
        val model = viewModel(api, store)
        model.fill()

        model.logout()

        assertEquals(1, api.logoutCalls)
        assertTrue(model.state.value.signedOut)
        assertFalse(model.state.value.done)
        assertNull(store.accessToken())
        assertEquals("", model.state.value.currentPassword)
    }
}

private class FakeMustChangeApi(
    private val changeResult: Response<Unit> = Response.success(Unit),
    private val transportFailure: Throwable? = null,
) : AuthApi {
    var changeCalls = 0
        private set
    var logoutCalls = 0
        private set

    override suspend fun changePassword(body: ChangePasswordRequest): Response<Unit> {
        changeCalls++
        transportFailure?.let { throw it }
        return changeResult
    }

    override suspend fun logout(body: LogoutRequest): Response<Unit> {
        logoutCalls++
        return Response.success(Unit)
    }

    override suspend fun login(body: LoginRequest): Response<LoginResponse> = error("unused")
    override suspend fun refresh(body: RefreshRequest): Response<RefreshResponse> = error("unused")
    override suspend fun me(): Response<ProfileResponse> = error("unused")
    override suspend fun profile(): Response<ProfileResponse> = error("unused")
    override suspend fun updateProfile(body: UpdateProfileRequest): Response<ProfileResponse> = error("unused")
    override suspend fun reauth(body: com.trindade.app.network.ReauthRequest): Response<Unit> = error("unused")
    override suspend fun register(body: RegisterRequest): Response<RegisterResponse> = error("unused")
    override suspend fun setupStatus(): Response<SetupStatusResponse> = error("unused")
}

private class FakeMustChangeStore : TokenStore {
    private var access: String? = "access"
    private var refresh: String? = "refresh"
    private var role: String? = "Trabalhador"
    private var mustChangePassword: Boolean? = true

    override fun accessToken(): String? = access
    override fun refreshToken(): String? = refresh
    override fun role(): String? = role
    override fun mustChangePassword(): Boolean? = mustChangePassword

    override fun save(accessToken: String, refreshToken: String) {
        access = accessToken
        refresh = refreshToken
    }

    override fun saveRole(role: String) {
        this.role = role
    }

    override fun saveMustChangePassword(mustChangePassword: Boolean) {
        this.mustChangePassword = mustChangePassword
    }

    override fun clear() {
        access = null
        refresh = null
        role = null
        mustChangePassword = null
    }
}
