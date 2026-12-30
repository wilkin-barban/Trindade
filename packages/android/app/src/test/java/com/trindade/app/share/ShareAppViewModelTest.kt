package com.trindade.app.share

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
import com.trindade.app.contract.models.AuthUser
import com.trindade.app.contract.models.ChangePasswordRequest
import com.trindade.app.contract.models.CreateAdminCategoryRequest
import com.trindade.app.contract.models.CreateAdminDriverRequest
import com.trindade.app.contract.models.CreateAdminTaskRequest
import com.trindade.app.contract.models.CreateAdminVehicleRequest
import com.trindade.app.contract.models.DashboardSummary
import com.trindade.app.contract.models.HealthResponse
import com.trindade.app.contract.models.LatestReleaseResponse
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
import com.trindade.app.contract.models.UpdateTimeSlotsRequest
import com.trindade.app.contract.models.UpdateProfileRequest
import com.trindade.app.contract.models.UserOptionsResponse
import com.trindade.app.network.AdminApi
import com.trindade.app.network.AuthApi
import com.trindade.app.network.SystemApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.ResponseBody.Companion.create
import okhttp3.ResponseBody.Companion.toResponseBody
import retrofit2.Response

@OptIn(ExperimentalCoroutinesApi::class)
class ShareAppViewModelTest {

    private val user1 = AdminUserResponseUser(1, "ana.admin", "Ana Admin", 1, "Administrador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0))
    private val user2 = AdminUserResponseUser(2, "joao.silva", "João Silva", 2, "Trabalhador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0))
    private val fixtureUsers = listOf(user1, user2)

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `administrator sees admin privileges, loads users, and includes credentials`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authApi = FakeAuthApi(role = "Administrador", userId = 1)
        val authRepo = AuthRepository(authApi, FakeTokenStore("Administrador"), Json)
        val usersRepo = UsersRepository(adminApi)

        val vm = ShareAppViewModel(authRepo, usersRepo)

        assertTrue(vm.state.value.isAdmin)
        assertEquals(1, vm.state.value.users.size)
        assertEquals(2, vm.state.value.users.single().id)

        // Picking an account that already exists is the other mode; creating a worker is what the screen
        // offers first, so the test has to choose this one.
        vm.onCredentialModeSelect(ShareCredentialMode.EXISTING)
        vm.onUserSelect(2)
        assertEquals(2, vm.state.value.selectedUserId)
        assertEquals("João Silva", vm.state.value.displayName)
        assertEquals("joao.silva", vm.state.value.username)
        // Sin precarga: antes de restablecer no hay contraseña que el mensaje pueda prometer.
        assertNull(vm.currentTemporaryPassword())
        assertFalse(vm.canShareCredentials())
        assertFalse(vm.message().contains("Senha"))

        // El restablecimiento explícito genera la temporal del servidor, ligada a este usuario.
        vm.resetExistingPassword()
        assertEquals(listOf(2), adminApi.resets)
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())
        assertTrue(vm.canShareCredentials())

        val message = vm.message()
        assertTrue(message.contains("Olá, *João Silva*!"))
        assertTrue(message.contains("Usuário: *joao.silva*"))
        assertTrue(message.contains("Senha temporária: *TempDoServidor123*"))
        assertTrue(message.contains("No primeiro acesso, você deverá trocar esta senha."))

        // Disabling credentials hides them from message
        vm.onIncludeCredentialsToggle(false)
        assertFalse(vm.state.value.includeCredentials)
        assertFalse(vm.message().contains("🔐 *Suas Credenciais:*"))
    }

    @Test
    fun `worker does not get admin privileges, does not load users, and excludes credentials`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authApi = FakeAuthApi(role = "Trabalhador", userId = 2)
        val authRepo = AuthRepository(authApi, FakeTokenStore("Trabalhador"), Json)
        val usersRepo = UsersRepository(adminApi)

        val vm = ShareAppViewModel(authRepo, usersRepo)

        assertFalse(vm.state.value.isAdmin)
        assertTrue(vm.state.value.users.isEmpty())
        assertFalse(vm.message().contains("🔐 *Suas Credenciais:*"))
    }

    @Test
    fun `platform selection updates message content accordingly`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authApi = FakeAuthApi(role = "Trabalhador", userId = 2)
        val authRepo = AuthRepository(authApi, FakeTokenStore("Trabalhador"), Json)
        val usersRepo = UsersRepository(adminApi)

        val vm = ShareAppViewModel(authRepo, usersRepo)

        // Default: Android
        assertEquals(SharePlatform.ANDROID, vm.state.value.platform)
        assertTrue(vm.message().contains("📱 *Aplicativo Android:*"))
        assertFalse(vm.message().contains("🌐 *Acesso Web"))

        // iOS
        vm.onPlatformSelect(SharePlatform.IOS)
        assertEquals(SharePlatform.IOS, vm.state.value.platform)
        assertFalse(vm.message().contains("📱 *Aplicativo Android:*"))
        assertTrue(vm.message().contains("🌐 *Acesso Web"))

        // Both
        vm.onPlatformSelect(SharePlatform.BOTH)
        assertEquals(SharePlatform.BOTH, vm.state.value.platform)
        assertTrue(vm.message().contains("📱 *Aplicativo Android:*"))
        assertTrue(vm.message().contains("🌐 *Acesso Web"))
    }

    @Test
    fun `phone changes apply mask and whatsapp link uses normalized international number`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authApi = FakeAuthApi(role = "Trabalhador", userId = 2)
        val authRepo = AuthRepository(authApi, FakeTokenStore("Trabalhador"), Json)
        val usersRepo = UsersRepository(adminApi)

        val vm = ShareAppViewModel(authRepo, usersRepo)
        assertNull(vm.whatsappLink())

        vm.onPhoneChange("11988887777")
        assertEquals("11988887777", vm.state.value.phone)

        val link = vm.whatsappLink()
        assertNotNull(link)
        assertTrue(link!!.startsWith("https://api.whatsapp.com/send?phone=5511988887777&text="))
    }
    @Test
    fun `a new worker is explicitly created without a password and shares the server temporary`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        // Creation is what the screen offers first.
        assertEquals(ShareCredentialMode.CREATE, vm.state.value.credentialMode)

        vm.onQuickNameChange("Pedro")
        assertEquals("pedro", vm.quickLogin())

        // Antes de crear, la vista previa no promete usuario ni contraseña.
        val preview = vm.message()
        assertTrue(preview.contains("Olá, *Pedro*!"))
        assertFalse(preview.contains("Senha"))
        assertFalse(vm.canShareCredentials())

        // Explicit creation via button (S9, S11)
        vm.createWorker()

        assertEquals(1, adminApi.created.size)
        val body = adminApi.created.first()
        assertEquals("pedro", body["username"]?.toString()?.trim('"'))
        assertEquals("Pedro", body["display_name"]?.toString()?.trim('"'))
        // Sin contraseña en el pedido: la genera el servidor.
        assertNull(body["password"])
        // The role travels as a JSON number, which is what the backend schema refuses to read otherwise.
        assertEquals("2", body["role_id"]?.toString())
        assertEquals("pedro", vm.state.value.createdUsername)
        assertTrue(vm.state.value.createSuccess)
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())
        assertTrue(vm.canShareCredentials())
        assertTrue(vm.message().contains("Senha temporária: *TempDoServidor123*"))
    }

    @Test
    fun `a worker the company already has is not created again and shares nothing until reset`() {
        // The login the derivation produces for "Joao Silva" is joaosilva, and this plant already has it.
        val known = AdminUserResponseUser(3, "joaosilva", "Joao Silva", 2, "Trabalhador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0))
        val adminApi = FakeAdminApi(fixtureUsers + known)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        // Joao Silva already works here: the login exists, so the credentials in the message work too.
        vm.onQuickNameChange("Joao Silva")

        // Ya existe: no hay temporal que compartir hasta restablecerla en el modo existente.
        assertFalse(vm.canShareCredentials())
        assertFalse(kotlinx.coroutines.runBlocking { vm.ensureWorkerCreated() })
        assertEquals(0, adminApi.created.size)

        vm.createWorker()

        assertFalse(vm.state.value.createSuccess)
        assertEquals(ShareCreateError.ALREADY_EXISTS, vm.state.value.createError)
        assertEquals(0, adminApi.created.size)
    }

    @Test
    fun `sharing or copying without prior explicit creation is refused and asks for registration`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.onQuickNameChange("Pedro")
        // Did not call vm.createWorker() yet!
        assertFalse(vm.canShareCredentials())

        val canProceed = kotlinx.coroutines.runBlocking { vm.ensureWorkerCreated() }

        assertFalse(canProceed)
        assertEquals(ShareCreateError.CREATION_REQUIRED, vm.state.value.createError)
        // No user was created on the server behind the admin's back (S12)
        assertEquals(0, adminApi.created.size)

        // Now register explicitly
        vm.createWorker()
        assertEquals(1, adminApi.created.size)
        assertTrue(vm.canShareCredentials())

        // Now sharing/copying succeeds without re-creating
        val proceedAfter = kotlinx.coroutines.runBlocking { vm.ensureWorkerCreated() }
        assertTrue(proceedAfter)
        assertEquals(1, adminApi.created.size)
    }

    @Test
    fun `a taken login keeps the account out and says why`() {
        val adminApi = FakeAdminApi(fixtureUsers, createStatus = 409)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.onQuickNameChange("Ana Admin")
        vm.createWorker()

        assertEquals(ShareCreateError.DUPLICATED, vm.state.value.createError)
        assertFalse(vm.state.value.createSuccess)
        assertNull(vm.state.value.createdUsername)
    }

    @Test
    fun `a name without letters asks for a login instead of creating an empty one`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.createWorker()

        assertEquals(ShareCreateError.NAME_REQUIRED, vm.state.value.createError)
        assertFalse(vm.state.value.createSuccess)
        assertTrue(adminApi.created.isEmpty())
    }

    @Test
    fun `preparing the APK asks the server instead of downloading the file`() {
        val api = FakePrepareApkApi(prepared = preparedRelease())
        val vm = adminViewModel(prepareApi = api)

        vm.prepareApk()

        assertEquals("The button asks the server to prepare the APK, it no longer fetches the file", 1, api.calls)
        assertFalse("The button stops saying it prepares once the server answered", vm.state.value.preparingApk)
    }

    @Test
    fun `the prepared release reaches the screen as version, build, size and hash`() {
        val vm = adminViewModel(prepareApi = FakePrepareApkApi(prepared = preparedRelease()))

        vm.prepareApk()

        assertEquals(
            PreparedApk(
                version = "v0.9.1",
                buildNumber = 42,
                size = 11 * 1024 * 1024,
                sha256 = APK_SHA256,
            ),
            vm.state.value.preparedApk,
        )
        assertNull("A prepared release is not also a failure", vm.state.value.apkPrepareError)
    }

    @Test
    fun `a refusal is shown as the sentence of its code and never as the server's message`() {
        val vm = adminViewModel(
            prepareApi = FakePrepareApkApi(
                status = 502,
                body = "{\"error\":\"APK preparation failed\",\"code\":\"APK_RELEASE_NOT_NEWER\"," +
                    "\"message\":\"The published release is not newer than the build already served\"}",
            ),
        )

        vm.prepareApk()

        assertEquals(
            "The code is what travels; the server's English sentence is not ours to draw",
            R.string.share_apk_prepare_not_newer,
            vm.state.value.apkPrepareError?.message,
        )
        assertNull("A refusal prepared nothing, so no result may be shown", vm.state.value.preparedApk)
    }

    @Test
    fun `the answer of a preparation replaces the answer of an earlier action`() {
        val vm = adminViewModel(prepareApi = FakePrepareApkApi(prepared = preparedRelease()))
        // A refusal left behind by an earlier action, which the dialog would otherwise show first.
        vm.createWorker()
        assertEquals(ShareCreateError.NAME_REQUIRED, vm.state.value.createError)

        vm.prepareApk()

        assertNull("A stale refusal must not hide what the server just prepared", vm.state.value.createError)
        assertNotNull("The preparation's own answer is the one on screen", vm.state.value.preparedApk)
    }

    @Test
    fun `the three codes of the internal channel never arrive as the generic sentence`() {
        val sentences = mapOf(
            "APK_CHANNEL_UNREACHABLE" to R.string.share_apk_prepare_channel_unreachable,
            "APK_CHANNEL_INCOMPLETE" to R.string.share_apk_prepare_channel_incomplete,
            "APK_BUILD_DISAGREES" to R.string.share_apk_prepare_build_disagrees,
            "APK_TARGET_BUSY" to R.string.share_apk_prepare_target_busy,
            "APK_PREPARE_BUSY" to R.string.share_apk_prepare_busy,
        )

        sentences.forEach { (code, sentence) ->
            val error = ShareApkPrepareError.of(code, 502)

            assertEquals("$code must name its own sentence", sentence, error.message)
            assertFalse("$code must not draw the generic refusal", error.message == R.string.share_apk_failed)
            assertFalse("$code must not arrive as an unnamed refusal", error == ShareApkPrepareError.REFUSED)
        }
    }

    @Test
    fun `every refusal code the server can answer has a sentence of ours`() {
        val sentences = mapOf(
            "APK_RELEASE_UNREACHABLE" to R.string.share_apk_prepare_release_unreachable,
            "APK_ASSET_MISSING" to R.string.share_apk_prepare_asset_missing,
            "APK_CHECKSUM_MISSING" to R.string.share_apk_prepare_checksum_missing,
            "APK_CHECKSUM_MISMATCH" to R.string.share_apk_prepare_checksum_mismatch,
            "APK_VERSION_CODE_UNREADABLE" to R.string.share_apk_prepare_version_unreadable,
            "APK_RELEASE_NOT_NEWER" to R.string.share_apk_prepare_not_newer,
            "APK_WRITE_FAILED" to R.string.share_apk_prepare_write_failed,
        )

        sentences.forEach { (code, sentence) ->
            assertEquals("$code must be translated, not inherited from the server", sentence, ShareApkPrepareError.of(code, 502).message)
        }
        assertEquals(
            "The administrator-only route answers 403 when a worker tries it",
            R.string.share_apk_prepare_forbidden,
            ShareApkPrepareError.of(null, 403).message,
        )
        assertEquals(
            "A code this build does not know still gets a sentence of ours",
            R.string.share_apk_failed,
            ShareApkPrepareError.of("APK_SOMETHING_NEW", 502).message,
        )
    }

    @Test
    fun `a preparation that never reached the server says so`() {
        val vm = adminViewModel(prepareApi = FakePrepareApkApi(failure = java.io.IOException("offline")))

        vm.prepareApk()

        assertEquals(
            "No answer from the server is a sentence about the connection, not about the release",
            R.string.share_apk_prepare_unreachable,
            vm.state.value.apkPrepareError?.message,
        )
        assertFalse(vm.state.value.preparingApk)
    }

    @Test
    fun `preparing the APK creates no account and rewrites no password`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val vm = adminViewModel(adminApi = adminApi, prepareApi = FakePrepareApkApi(prepared = preparedRelease()))
        vm.onQuickNameChange("Novo Operário")

        vm.prepareApk()

        assertTrue("Only the WhatsApp send creates the worker; preparing the APK must not", adminApi.created.isEmpty())
        assertTrue("Preparing the APK must not reset anyone's password", adminApi.resets.isEmpty())
        assertNull(vm.state.value.createdUsername)
    }

    @Test
    fun `a second tap while the server prepares does not ask twice`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val api = FakePrepareApkApi(prepared = preparedRelease(), gate = gate)
        val vm = adminViewModel(prepareApi = api)

        vm.prepareApk()
        assertTrue("The button reports the attempt while it runs", vm.state.value.preparingApk)
        vm.prepareApk()
        assertEquals("A second tap during the preparation must not start a second request", 1, api.calls)

        gate.complete(Unit)
        assertFalse(vm.state.value.preparingApk)
    }

    private fun adminViewModel(
        adminApi: FakeAdminApi = FakeAdminApi(fixtureUsers),
        prepareApi: PrepareApkApi? = null,
    ) = ShareAppViewModel(
        AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json),
        UsersRepository(adminApi),
        prepareApkApi = prepareApi,
    )

    @Test
    fun `existing user shares only after an explicit reset, never via PATCH`() = runTest {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.onCredentialModeSelect(ShareCredentialMode.EXISTING)
        vm.onUserSelect(2)
        assertFalse("sin temporal no se comparte", vm.ensureWorkerCreated())
        assertTrue("nada se restableció por detrás", adminApi.resets.isEmpty())
        assertTrue("ningún PATCH silencioso", adminApi.updated.isEmpty())

        vm.resetExistingPassword()
        assertEquals(listOf(2), adminApi.resets)
        assertTrue(vm.ensureWorkerCreated())
        assertTrue(vm.message().contains("Senha temporária: *TempDoServidor123*"))

        // Repetir el compartir no vuelve a restablecer: la temporal sigue siendo la de este usuario.
        assertTrue(vm.ensureWorkerCreated())
        assertEquals(1, adminApi.resets.size)
    }

    @Test
    fun `failed reset on existing user blocks sharing`() = runTest {
        val adminApi = FakeAdminApi(fixtureUsers, resetStatus = 500)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.onCredentialModeSelect(ShareCredentialMode.EXISTING)
        vm.onUserSelect(2)
        vm.resetExistingPassword()

        assertNull(vm.currentTemporaryPassword())
        assertFalse(vm.ensureWorkerCreated())
        assertEquals(false, vm.state.value.actionFeedback?.isSuccess)
    }

    @Test
    fun `changing name mode user or credentials invalidates the temporary`() {
        val adminApi = FakeAdminApi(fixtureUsers)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        vm.onQuickNameChange("Pedro")
        vm.createWorker()
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())

        // Cambiar el nombre invalida la temporal del anterior.
        vm.onQuickNameChange("Maria")
        assertNull(vm.currentTemporaryPassword())
        assertFalse(vm.message().contains("TempDoServidor123"))

        // Y en el modo existente, cambiar de usuario o de modo también.
        vm.onCredentialModeSelect(ShareCredentialMode.EXISTING)
        vm.onUserSelect(2)
        vm.resetExistingPassword()
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())
        vm.onUserSelect(null)
        assertNull(vm.currentTemporaryPassword())

        vm.onUserSelect(2)
        vm.resetExistingPassword()
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())
        vm.onCredentialModeSelect(ShareCredentialMode.CREATE)
        assertNull(vm.currentTemporaryPassword())

        vm.onCredentialModeSelect(ShareCredentialMode.EXISTING)
        vm.onUserSelect(2)
        vm.resetExistingPassword()
        assertEquals("TempDoServidor123", vm.currentTemporaryPassword())
        vm.onIncludeCredentialsToggle(false)
        assertNull(vm.currentTemporaryPassword())
    }

    @Test
    fun `latestRelease updates ShareAppViewModel release metadata from backend`() {
        val systemApi = object : SystemApi {
            override suspend fun dashboardSummary(): Response<DashboardSummary> = error("unused")
            override suspend fun userOptions(): Response<UserOptionsResponse> = error("unused")
            override suspend fun health(): Response<HealthResponse> = error("unused")
            override suspend fun latestRelease(): Response<LatestReleaseResponse> = Response.success(
                LatestReleaseResponse(
                    version = "0.8.12",
                    apkUrl = "https://cdn.example.com/trindade-0.8.12.apk",
                    apkName = "trindade-0.8.12.apk",
                    apkSize = null,
                    buildNumber = 8017,
                    publishedAt = null,
                    webUrl = "https://web.example.com",
                ),
            )
        }
        val vm = ShareAppViewModel(
            AuthRepository(FakeAuthApi(role = "Trabalhador", userId = 2), FakeTokenStore("Trabalhador"), Json),
            UsersRepository(FakeAdminApi(fixtureUsers)),
            systemApi = systemApi,
        )

        assertEquals("v0.8.12", vm.state.value.release.version)
        assertEquals("https://cdn.example.com/trindade-0.8.12.apk", vm.state.value.release.apkUrl)
        assertEquals("https://web.example.com", vm.state.value.release.webUrl)
        assertTrue(vm.message().contains("(v0.8.12):"))
    }

    @Test
    fun `existing user selector excludes Administrador and inactive accounts from reset`() {
        val inactiveWorker = AdminUserResponseUser(3, "inativo", "Inativo", 2, "Trabalhador", 0, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0))
        val adminApi = FakeAdminApi(fixtureUsers + inactiveWorker)
        val authRepo = AuthRepository(FakeAuthApi(role = "Administrador", userId = 1), FakeTokenStore("Administrador"), Json)
        val vm = ShareAppViewModel(authRepo, UsersRepository(adminApi))

        assertTrue(vm.state.value.users.none { it.id == 1 || it.id == 3 })
        assertEquals(listOf(2), vm.state.value.users.map { it.id })
    }
}


private class FakeAdminApi(
    private val rows: List<AdminUserResponseUser>,
    /** What `POST /api/admin/users` gets, so the test can read the role and password that were sent. */
    val created: MutableList<JsonObject> = mutableListOf(),
    val updated: MutableList<Pair<Int, JsonObject>> = mutableListOf(),
    val resets: MutableList<Int> = mutableListOf(),
    private val createStatus: Int = 201,
    private val updateStatus: Int = 200,
    private val resetStatus: Int = 200,
) : AdminApi {
    override suspend fun users(): Response<AdminUsersResponse> = Response.success(AdminUsersResponse(rows))
    override suspend fun createUser(body: JsonObject): Response<AdminUserResponse> {
        if (createStatus == 409) {
            return Response.error(
                409,
                okhttp3.ResponseBody.Companion.create(
                    "application/json".toMediaTypeOrNull(),
                    "{\"error\":\"USERNAME_TAKEN\"}",
                ),
            )
        }
        created.add(body)
        val user = AdminUserResponseUser(
            id = 99,
            username = body["username"]?.toString()?.trim('"') ?: "nuevo",
            displayName = body["display_name"]?.toString()?.trim('"') ?: "Nuevo",
            roleId = 2,
            roleName = "Trabalhador",
            isActive = 1,
            mustChangePassword = true,
            erpCredentialConfigured = false,
            createdAt = "now",
                    hasHistory = false,
                    historyCounts = AdminUserHistoryCounts(0, 0, 0, 0),
        )
        return Response.success(AdminUserResponse(user, temporaryPassword = "TempDoServidor123"))
    }
    override suspend fun updateUser(id: Int, body: JsonObject): Response<AdminUserResponse> {
        if (updateStatus != 200) {
            return Response.error(
                updateStatus,
                okhttp3.ResponseBody.Companion.create(
                    "application/json".toMediaTypeOrNull(),
                    "{\"error\":\"SERVER_ERROR\"}",
                ),
            )
        }
        updated.add(id to body)
        val user = rows.find { it.id == id } ?: rows.first()
        return Response.success(AdminUserResponse(user))
    }
    override suspend fun resetUserPassword(id: Int): Response<AdminUserResponse> {
        if (resetStatus != 200) {
            return Response.error(
                resetStatus,
                okhttp3.ResponseBody.Companion.create(
                    "application/json".toMediaTypeOrNull(),
                    "{\"error\":\"SERVER_ERROR\"}",
                ),
            )
        }
        resets.add(id)
        val user = rows.find { it.id == id } ?: rows.first()
        return Response.success(AdminUserResponse(user, temporaryPassword = "TempDoServidor123"))
    }
    override suspend fun deleteUserDefinitive(id: Int): Response<JsonObject> = error("unused")
    override suspend fun deleteUser(id: Int): Response<Unit> = error("unused")
    override suspend fun deleteDriver(id: Int): Response<Unit> = Response.success(Unit)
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

private class FakeAuthApi(val role: String, val userId: Int) : AuthApi {
    override suspend fun profile(): Response<ProfileResponse> = Response.success(
        ProfileResponse(user = ProfileResponseUser(userId, "username", "Display", role, false)),
    )
    override suspend fun me(): Response<ProfileResponse> = profile()
    override suspend fun login(body: LoginRequest): Response<LoginResponse> = error("unused")
    override suspend fun refresh(body: RefreshRequest): Response<RefreshResponse> = error("unused")
    override suspend fun logout(body: LogoutRequest): Response<Unit> = error("unused")
    override suspend fun updateProfile(body: UpdateProfileRequest): Response<ProfileResponse> = error("unused")
    override suspend fun changePassword(body: ChangePasswordRequest): Response<Unit> = error("unused")
    override suspend fun reauth(body: com.trindade.app.network.ReauthRequest): Response<Unit> = error("unused")
    override suspend fun register(body: RegisterRequest): Response<RegisterResponse> = error("unused")
    override suspend fun setupStatus(): Response<SetupStatusResponse> = error("unused")
}

private class FakeTokenStore(private val roleName: String) : TokenStore {
    override fun accessToken(): String = "token"
    override fun refreshToken(): String = "refresh"
    override fun role(): String = roleName
    override fun save(accessToken: String, refreshToken: String) {}
    override fun saveRole(role: String) {}
    override fun clear() {}
}

/** The digest the contract publishes for a prepared binary, in the shape the server validates. */
private const val APK_SHA256 =
    "9f2c1c7d0a4b3e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7"

private fun preparedRelease(
    version: String = "v0.9.1",
    buildNumber: Int = 42,
    size: Int = 11 * 1024 * 1024,
    sha256: String = APK_SHA256,
) = PreparedRelease(
    version = version,
    buildNumber = buildNumber,
    fileName = "trindade-$version.apk",
    sha256 = sha256,
    propertySize = size,
    preparedAt = "2026-01-01T00:00:00.000Z",
)

/**
 * Answers `POST /api/app/prepare-apk` without a server, in the three shapes that matter: the release it
 * prepared, the refusal it answered with, and the connection it could not make.
 *
 * The [gate] holds the attempt open so the test can look at the button while the server is still working,
 * which is the state a second tap would otherwise start over.
 */
private class FakePrepareApkApi(
    private val prepared: PreparedRelease? = null,
    private val status: Int? = null,
    private val body: String? = null,
    private val failure: Throwable? = null,
    private val gate: CompletableDeferred<Unit>? = null,
) : PrepareApkApi {
    var calls = 0

    override suspend fun prepareApk(): Response<PreparedRelease> {
        calls += 1
        gate?.await()
        failure?.let { throw it }
        if (status != null) {
            return Response.error(status, (body ?: "").toResponseBody("application/json".toMediaTypeOrNull()))
        }
        return Response.success(prepared)
    }
}
