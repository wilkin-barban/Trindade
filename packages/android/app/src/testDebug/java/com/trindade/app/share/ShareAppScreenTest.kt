package com.trindade.app.share

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.admin.UsersRepository
import com.trindade.app.auth.AuthRepository
import com.trindade.app.auth.TokenStore
import com.trindade.app.contract.models.AdminCategoriesResponse
import com.trindade.app.contract.models.AdminCategoryResponse
import com.trindade.app.contract.models.AdminDriverResponse
import com.trindade.app.contract.models.AdminDriversResponse
import com.trindade.app.contract.models.AdminTaskResponse
import com.trindade.app.contract.models.AdminTasksResponse
import com.trindade.app.contract.models.AdminUserResponse
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.AdminUserHistoryCounts
import com.trindade.app.contract.models.AdminUsersResponse
import com.trindade.app.contract.models.AdminVehicleResponse
import com.trindade.app.contract.models.AdminVehiclesResponse
import com.trindade.app.contract.models.ChangePasswordRequest
import com.trindade.app.contract.models.CreateAdminCategoryRequest
import com.trindade.app.contract.models.CreateAdminDriverRequest
import com.trindade.app.contract.models.CreateAdminTaskRequest
import com.trindade.app.contract.models.CreateAdminVehicleRequest
import com.trindade.app.contract.models.LoginRequest
import com.trindade.app.contract.models.LoginResponse
import com.trindade.app.contract.models.LogoutRequest
import com.trindade.app.contract.models.PreparedRelease
import com.trindade.app.contract.models.ProfileResponse
import com.trindade.app.contract.models.ProfileResponseUser
import com.trindade.app.contract.models.RefreshRequest
import com.trindade.app.contract.models.RefreshResponse
import com.trindade.app.contract.models.RegisterRequest
import com.trindade.app.contract.models.RegisterResponse
import com.trindade.app.contract.models.SetupStatusResponse
import com.trindade.app.contract.models.TimeSlotsResponse
import com.trindade.app.contract.models.UpdateProfileRequest
import com.trindade.app.contract.models.UpdateTimeSlotsRequest
import com.trindade.app.network.AdminApi
import com.trindade.app.network.AuthApi
import com.trindade.app.ui.theme.TrindadeTheme
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import retrofit2.Response

@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ShareAppScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun str(id: Int): String = context.getString(id)

    private fun viewModel(
        prepareApi: PrepareApkApi = FakeScreenPrepareApkApi(Response.success(screenPreparedRelease())),
    ): ShareAppViewModel {
        val adminApi = ScreenFakeAdminApi()
        val authRepo = AuthRepository(ScreenFakeAuthApi(), ScreenFakeTokenStore("Administrador"), Json)
        return ShareAppViewModel(authRepo, UsersRepository(adminApi), prepareApkApi = prepareApi)
    }

    @Test
    fun `create button exists, because the temporary only exists after creating`() {
        val vm = viewModel()
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        // La temporal la genera el servidor al crear: sin botón de crear no habría credencial que compartir,
        // y copiar/enviar con credenciales queda bloqueado hasta tenerla.
        composeRule.onAllNodesWithText(str(R.string.share_create_button)).assertCountEquals(1)
        composeRule.onNodeWithText(str(R.string.share_temporary_password_hint)).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `the QR card is drawn with no operator chosen and a password still pending`() {
        // El estado inicial es justo el que dejaba el QR en blanco en la web: modo crear, sin nombre escrito y
        // sin operario creado. El código es el enlace de descarga, así que se dibuja igual.
        val vm = viewModel()
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(str(R.string.share_qr_code_title)).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.share_qr_without_phone)).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithContentDescription(str(R.string.share_qr_code_alt)).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `the QR card still points at the download once a phone is written`() {
        val vm = viewModel()
        vm.onPhoneChange("11999998888")
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        // Con celular escrito el QR sigue siendo descarga/web: nunca la conversación ni credenciales.
        composeRule.onNodeWithText(str(R.string.share_qr_without_phone)).performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText(str(R.string.share_qr_with_phone)).assertCountEquals(0)
        composeRule.onNodeWithContentDescription(str(R.string.share_qr_code_alt)).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `a validation error still opens the error dialog`() {
        val vm = viewModel()
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        // Sin nombre, el alta se rechaza con la frase que corresponde, y la frase se lee en el diálogo.
        vm.createWorker()
        composeRule.waitForIdle()
        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.share_create_name_required)).assertIsDisplayed()
    }

    @Test
    fun `preparing the APK shows the prepared release in the result dialog`() {
        val vm = viewModel(prepareApi = FakeScreenPrepareApkApi(Response.success(screenPreparedRelease())))
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(str(R.string.share_send_apk)).performScrollTo().performClick()

        // El resultado dice las cuatro cosas que el servidor dejó en disco: versión, build, tamaño y hash.
        val expected = str(R.string.share_apk_prepared_title) + "\n\n" + context.getString(
            R.string.share_apk_prepared_body,
            "v0.9.1",
            42,
            "11.0 MB",
            SCREEN_APK_SHA256,
        )
        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(expected).assertIsDisplayed()
    }

    @Test
    fun `a refused preparation shows our sentence and never the server's message`() {
        val serverMessage = "The published release is not newer than the build already served"
        val vm = viewModel(
            prepareApi = FakeScreenPrepareApkApi(
                Response.error(
                    502,
                    (
                        "{\"error\":\"APK preparation failed\",\"code\":\"APK_RELEASE_NOT_NEWER\"," +
                            "\"message\":\"$serverMessage\"}"
                        ).toResponseBody("application/json".toMediaTypeOrNull()),
                ),
            ),
        )
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(str(R.string.share_send_apk)).performScrollTo().performClick()

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.share_apk_prepare_not_newer)).assertIsDisplayed()
        composeRule.onAllNodesWithText(serverMessage, substring = true).assertCountEquals(0)
    }

    @Test
    fun `a preparation that fails opens the error dialog and dismisses clean`() {
        val vm = viewModel(
            prepareApi = FakeScreenPrepareApkApi(Response.error(500, "".toResponseBody())),
        )
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(str(R.string.share_send_apk)).performScrollTo().performClick()

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.action_result_error)).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.share_apk_failed)).assertIsDisplayed()

        composeRule.onNodeWithText(str(R.string.action_result_close)).performClick()
        composeRule.onAllNodesWithText(str(R.string.share_apk_failed)).assertCountEquals(0)
    }

    @Test
    fun `sending to WhatsApp never renders opening WhatsApp note and launches cleanly`() {
        val vm = viewModel()
        vm.onIncludeCredentialsToggle(false)
        vm.onPhoneChange("11999998888")
        composeRule.setContent {
            TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(str(R.string.share_send_whatsapp)).performScrollTo().performClick()

        composeRule.onAllNodesWithText(str(R.string.share_note_opening_whatsapp)).assertCountEquals(0)
        composeRule.onNode(isDialog()).assertDoesNotExist()
    }

    @Test
    fun `sending to WhatsApp opens error ActionResultDialog when startActivity throws`() {
        val vm = viewModel()
        vm.onIncludeCredentialsToggle(false)
        vm.onPhoneChange("11999998888")
        val failingContext = object : ContextWrapper(context) {
            override fun startActivity(intent: Intent?) {
                throw ActivityNotFoundException("no handler")
            }
        }
        composeRule.setContent {
            CompositionLocalProvider(LocalContext provides failingContext) {
                TrindadeTheme { ShareAppScreen(providedViewModel = vm) }
            }
        }

        composeRule.onNodeWithText(str(R.string.share_send_whatsapp)).performScrollTo().performClick()

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.action_result_error)).assertIsDisplayed()
        composeRule.onNodeWithText(str(R.string.open_app_failed)).assertIsDisplayed()
    }
}

private class FakeScreenPrepareApkApi(
    private val answer: Response<PreparedRelease>,
) : PrepareApkApi {
    override suspend fun prepareApk(): Response<PreparedRelease> = answer
}

/** El hash que el servidor publica del binario preparado, en el largo que valida el contrato. */
private const val SCREEN_APK_SHA256 =
    "9f2c1c7d0a4b3e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7"

private fun screenPreparedRelease() = PreparedRelease(
    version = "v0.9.1",
    buildNumber = 42,
    fileName = "trindade-v0.9.1.apk",
    sha256 = SCREEN_APK_SHA256,
    propertySize = 11 * 1024 * 1024,
    preparedAt = "2026-01-01T00:00:00.000Z",
)

private class ScreenFakeAdminApi : AdminApi {
    private val rows = listOf(AdminUserResponseUser(1, "ana.admin", "Ana Admin", 1, "Administrador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0)))
    override suspend fun users(): Response<AdminUsersResponse> = Response.success(AdminUsersResponse(rows))
    override suspend fun createUser(body: JsonObject): Response<AdminUserResponse> =
        Response.success(AdminUserResponse(rows.first(), temporaryPassword = "TempDoServidor123"))
    override suspend fun updateUser(id: Int, body: JsonObject): Response<AdminUserResponse> = Response.success(AdminUserResponse(rows.first()))
    override suspend fun resetUserPassword(id: Int): Response<AdminUserResponse> =
        Response.success(AdminUserResponse(rows.first(), temporaryPassword = "TempDoServidor123"))
    override suspend fun deleteUserDefinitive(id: Int): Response<JsonObject> = error("unused")
    override suspend fun deleteUser(id: Int): Response<Unit> = error("unused")
    override suspend fun deleteDriver(id: Int): Response<Unit> = error("unused")
    override suspend fun categories(): Response<AdminCategoriesResponse> = error("unused")
    override suspend fun createCategory(body: CreateAdminCategoryRequest): Response<AdminCategoryResponse> = error("unused")
    override suspend fun updateCategory(id: Int, body: JsonObject): Response<AdminCategoryResponse> = error("unused")
    override suspend fun deleteCategory(id: Int): Response<Unit> = error("unused")
    override suspend fun drivers(): Response<AdminDriversResponse> = error("unused")
    override suspend fun createDriver(body: CreateAdminDriverRequest): Response<AdminDriverResponse> = error("unused")
    override suspend fun updateDriver(id: Int, body: JsonObject): Response<AdminDriverResponse> = error("unused")
    override suspend fun tasks(): Response<AdminTasksResponse> = error("unused")
    override suspend fun createTask(body: CreateAdminTaskRequest): Response<AdminTaskResponse> = error("unused")
    override suspend fun updateTask(id: Int, body: JsonObject): Response<AdminTaskResponse> = error("unused")
    override suspend fun deleteTask(id: Int): Response<Unit> = error("unused")
    override suspend fun timeSlots(): Response<TimeSlotsResponse> = error("unused")
    override suspend fun updateTimeSlots(body: UpdateTimeSlotsRequest): Response<TimeSlotsResponse> = error("unused")
    override suspend fun vehicles(): Response<AdminVehiclesResponse> = error("unused")
    override suspend fun createVehicle(body: CreateAdminVehicleRequest): Response<AdminVehicleResponse> = error("unused")
    override suspend fun updateVehicle(id: Int, body: JsonObject): Response<AdminVehicleResponse> = error("unused")
    override suspend fun deleteVehicle(id: Int): Response<Unit> = error("unused")
}

private class ScreenFakeAuthApi : AuthApi {
    override suspend fun profile(): Response<ProfileResponse> = Response.success(
        ProfileResponse(user = ProfileResponseUser(1, "ana.admin", "Ana Admin", "Administrador", false)),
    )
    override suspend fun me(): Response<ProfileResponse> = profile()
    override suspend fun login(body: LoginRequest): Response<LoginResponse> = error("unused")
    override suspend fun refresh(body: RefreshRequest): Response<RefreshResponse> = error("unused")
    override suspend fun logout(body: LogoutRequest): Response<Unit> = error("unused")
    override suspend fun updateProfile(body: UpdateProfileRequest): Response<ProfileResponse> = error("unused")
    override suspend fun changePassword(body: ChangePasswordRequest): Response<Unit> = error("unused")
    override suspend fun register(body: RegisterRequest): Response<RegisterResponse> = error("unused")
    override suspend fun reauth(body: com.trindade.app.network.ReauthRequest): Response<Unit> = error("unused")
    override suspend fun setupStatus(): Response<SetupStatusResponse> = error("unused")
}

private class ScreenFakeTokenStore(private val roleName: String) : TokenStore {
    override fun accessToken(): String = "token"
    override fun refreshToken(): String = "refresh"
    override fun role(): String = roleName
    override fun save(accessToken: String, refreshToken: String) {}
    override fun saveRole(role: String) {}
    override fun clear() {}
}
