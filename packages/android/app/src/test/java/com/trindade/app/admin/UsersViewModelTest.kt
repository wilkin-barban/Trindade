package com.trindade.app.admin

import com.trindade.app.auth.AuthRepository
import com.trindade.app.auth.TokenStore
import com.trindade.app.contract.models.AdminCategoriesResponse
import com.trindade.app.contract.models.AdminCategoryResponse
import com.trindade.app.contract.models.AdminDriverResponse
import com.trindade.app.contract.models.AdminDriversResponse
import com.trindade.app.contract.models.AdminTaskResponse
import com.trindade.app.contract.models.AdminTasksResponse
import com.trindade.app.contract.models.AdminUserResponse
import com.trindade.app.R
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
import com.trindade.app.network.AdminApi
import com.trindade.app.network.AuthApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class UsersViewModelTest {
    private val adminUser = user(42, "admin", "Administrador Principal", 1, "Administrador", 1)
    private val workerUser = user(101, "carlos", "Carlos Trabalhador", 2, "Trabalhador", 1)
    private val inactiveUser = user(102, "maria", "Maria Inativa", 2, "Trabalhador", 0)
    private val fixtureUsers = listOf(adminUser, workerUser, inactiveUser)

    @Before fun setMain() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun resetMain() { Dispatchers.resetMain() }

    @Test fun `loads users and authenticated identity for exact Administrador`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val admin = viewModel(api, role = "Administrador", userId = 42)
        admin.load()

        assertEquals(fixtureUsers, admin.state.value.users)
        assertEquals(42, admin.state.value.currentUserId)
        assertEquals("Administrador", admin.state.value.role)
        assertTrue(admin.state.value.isAdmin)
        assertFalse(admin.state.value.loading)
        assertNull(admin.state.value.error)
        assertEquals(1, api.reads)

        // Admin can edit anyone (including self)
        assertTrue(admin.state.value.canEdit(adminUser))
        assertTrue(admin.state.value.canEdit(workerUser))

        // Admin can toggle and delete others, but NOT self
        assertTrue(admin.state.value.canToggle(workerUser))
        assertTrue(admin.state.value.canDelete(workerUser))
        assertFalse(admin.state.value.canToggle(adminUser))
        assertFalse(admin.state.value.canDelete(adminUser))
    }

    @Test fun `fails closed for worker, unknown or null role without issuing a read or write`() {
        // Worker session
        val workerApi = UserAdminApi(rows = fixtureUsers)
        val worker = viewModel(workerApi, role = "Trabalhador", userId = 101)
        worker.load()

        assertEquals(0, workerApi.reads)
        assertEquals(emptyList<AdminUserResponseUser>(), worker.state.value.users)
        assertFalse(worker.state.value.isAdmin)
        assertFalse(worker.state.value.canEdit(workerUser))
        assertFalse(worker.state.value.canToggle(workerUser))
        assertFalse(worker.state.value.canDelete(workerUser))

        worker.edit(workerUser)
        assertNull(worker.state.value.editingId)
        worker.toggle(workerUser)
        worker.requestDelete(workerUser)
        assertNull(worker.state.value.deleteTarget)
        worker.confirmDelete()
        worker.onUsernameChange("hacker")
        worker.onDisplayNameChange("Hacker")
        worker.save()
        assertEquals(0, workerApi.creates + workerApi.updates + workerApi.deletes)

        // Unknown role session
        val unknownApi = UserAdminApi(rows = fixtureUsers)
        val unknown = viewModel(unknownApi, role = "Gerente", userId = 999)
        unknown.load()

        assertEquals(0, unknownApi.reads)
        assertEquals(emptyList<AdminUserResponseUser>(), unknown.state.value.users)
        assertFalse(unknown.state.value.isAdmin)
        unknown.onUsernameChange("tentativa")
        unknown.save()
        assertEquals(0, unknownApi.creates + unknownApi.updates + unknownApi.deletes)

        // Unauthenticated / null profile
        val nullProfileApi = UserAdminApi(rows = fixtureUsers)
        val nullSession = viewModel(nullProfileApi, role = null, userId = null)
        nullSession.load()

        assertEquals(0, nullProfileApi.reads)
        assertEquals(emptyList<AdminUserResponseUser>(), nullSession.state.value.users)
        assertFalse(nullSession.state.value.isAdmin)
        assertEquals(UsersViewModel.UNREACHABLE.resId, nullSession.state.value.error?.resId)
        nullSession.save()
        assertEquals(0, nullProfileApi.creates + nullProfileApi.updates + nullProfileApi.deletes)
    }

    @Test fun `null profile clears authorization and blocks save toggle and delete`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val profileApi = UserProfileApi(role = "Administrador", userId = 42)
        val model = UsersViewModel(
            UsersRepository(api),
            AuthRepository(profileApi, UserStore(), Json),
        )

        // 1. Initial load as Admin succeeds
        model.load()
        assertEquals("Administrador", model.state.value.role)
        assertEquals(42, model.state.value.currentUserId)
        assertTrue(model.state.value.isAdmin)
        assertEquals(1, api.reads)

        // 2. Second load where profile returns null (e.g. session lost / unauthenticated)
        profileApi.role = null
        profileApi.userId = null
        model.load()

        // State must lose authorization entirely
        assertNull(model.state.value.role)
        assertNull(model.state.value.currentUserId)
        assertFalse(model.state.value.isAdmin)
        assertEquals(UsersViewModel.UNREACHABLE.resId, model.state.value.error?.resId)
        assertEquals(emptyList<AdminUserResponseUser>(), model.state.value.users)

        // 3. Mutation attempts issue NO repository calls
        model.onUsernameChange("hacker")
        model.onDisplayNameChange("Hacker")
        model.save()
        assertEquals(0, api.creates)
        assertEquals(0, api.updates)

        model.toggle(workerUser)
        assertEquals(0, api.updates)

        model.requestDelete(workerUser)
        assertNull(model.state.value.deleteTarget)
        model.confirmDelete()
        assertEquals(0, api.deletes)
    }

    @Test fun `in-flight load guards toggle and confirmDelete until reload completes`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val profileApi = UserProfileApi(role = "Administrador", userId = 42)
        val model = UsersViewModel(
            UsersRepository(api),
            AuthRepository(profileApi, UserStore(), Json),
        )

        // 1. Initial load as Admin completes
        model.load()
        assertEquals(1, api.reads)
        assertFalse(model.state.value.loading)
        assertTrue(model.state.value.isAdmin)

        // 2. Begin a second load that suspends in-flight
        val gate = CompletableDeferred<Unit>()
        profileApi.profileGate = gate
        model.load()
        assertTrue(model.state.value.loading)
        assertEquals("Administrador", model.state.value.role)

        // 3. Mutating calls during the in-flight window must be rejected
        model.toggle(workerUser)
        assertEquals(0, api.updates)

        model.requestDelete(workerUser)
        assertNull(model.state.value.deleteTarget)
        model.confirmDelete()
        assertEquals(0, api.deletes)

        model.save()
        assertEquals(0, api.creates)

        // 4. Complete the in-flight load with valid admin profile
        gate.complete(Unit)
        assertFalse(model.state.value.loading)
        assertTrue(model.state.value.isAdmin)
        assertEquals(2, api.reads)

        // 5. Mutating calls succeed now that reload finished
        model.toggle(workerUser)
        assertEquals(1, api.updates)
        assertEquals(101, api.lastUpdateId)

        model.requestDelete(workerUser)
        assertEquals(workerUser, model.state.value.deleteTarget)
        model.confirmDelete()
        assertEquals(1, api.deletes)
        assertEquals(101, api.lastDeleteId)
    }

    @Test fun `self-protection rules prevent self-toggle, self-delete, and self-username-role-status changes`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val admin = viewModel(api, role = "Administrador", userId = 42)
        admin.load()

        // 1. Self toggle is refused locally without network call
        assertFalse(admin.state.value.canToggle(adminUser))
        admin.toggle(adminUser)
        assertEquals(0, api.updates)

        // 2. Self delete is refused locally without network call
        assertFalse(admin.state.value.canDelete(adminUser))
        admin.requestDelete(adminUser)
        assertNull(admin.state.value.deleteTarget)
        admin.confirmDelete()
        assertEquals(0, api.deletes)

        // 3. Edit self: username editing is disabled, role and status change controls are disabled
        admin.edit(adminUser)
        assertEquals(42, admin.state.value.editingId)
        assertTrue(admin.state.value.isSelfEditing)
        assertFalse(admin.state.value.canEditUsername)
        assertFalse(admin.state.value.canChangeRole)
        assertFalse(admin.state.value.canChangeStatus)

        // Attempting to change username, role or status on self is ignored
        admin.onUsernameChange("novo_admin")
        assertEquals("admin", admin.state.value.username)
        admin.onRoleIdChange(2)
        assertEquals(1, admin.state.value.roleId)
        admin.onIsActiveChange(0)
        assertEquals(1, admin.state.value.isActive)
    }

    @Test fun `create validation enforces required username and display name and sends no password`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        // Missing username
        model.onUsernameChange("   ")
        model.onDisplayNameChange("Novo Usuário")
        model.save()
        assertEquals(UsersViewModel.USERNAME.resId, model.state.value.error?.resId)
        assertEquals(0, api.creates)

        // Missing display name
        model.onUsernameChange("novousuario")
        model.onDisplayNameChange("   ")
        model.save()
        assertEquals(UsersViewModel.DISPLAY_NAME.resId, model.state.value.error?.resId)
        assertEquals(0, api.creates)

        // Valid create without any password field: the server generates the temporary.
        api.writeResult = UserWriteResult.Saved(
            user = user(200, "novousuario", "Novo Usuário", 2, "Trabalhador", 1),
            temporaryPassword = "TempDoServidor123",
        )
        model.onDisplayNameChange("Novo Usuário")
        model.onRoleIdChange(2)
        model.save()
        assertEquals(1, api.creates)
        assertNotNull(api.lastCreateBody)
        assertEquals("novousuario", api.lastCreateBody!!["username"]?.jsonPrimitive?.content)
        assertEquals("Novo Usuário", api.lastCreateBody!!["display_name"]?.jsonPrimitive?.content)
        assertFalse("Create must not propose a password", api.lastCreateBody!!.containsKey("password"))
        assertEquals("2", api.lastCreateBody!!["role_id"]?.jsonPrimitive?.content)
        // La temporal se muestra una vez, en su diálogo, en vez del aviso genérico de éxito.
        assertEquals("novousuario", model.state.value.temporaryPassword?.username)
        assertEquals("TempDoServidor123", model.state.value.temporaryPassword?.password)
        assertNull(model.state.value.outcome)
        model.dismissTemporaryPassword()
        assertNull(model.state.value.temporaryPassword)
    }

    @Test fun `edit self updates display name while omitting username, role, status and password`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        model.edit(adminUser)
        assertTrue(model.state.value.isSelfEditing)

        model.onDisplayNameChange("Admin Atualizado")
        model.save()

        assertEquals(1, api.updates)
        assertEquals(42, api.lastUpdateId)
        assertNotNull(api.lastUpdateBody)
        assertEquals("Admin Atualizado", api.lastUpdateBody!!["display_name"]?.jsonPrimitive?.content)
        assertFalse("Self edit must not carry a password", api.lastUpdateBody!!.containsKey("password"))
        // Self-protection: username, role_id, and is_active must not be sent
        val usernameVal = api.lastUpdateBody!!["username"]
        assertTrue(usernameVal == null || usernameVal is JsonNull)
        val roleIdVal = api.lastUpdateBody!!["role_id"]
        assertTrue(roleIdVal == null || roleIdVal is JsonNull)
        val isActiveVal = api.lastUpdateBody!!["is_active"]
        assertTrue(isActiveVal == null || isActiveVal is JsonNull)
    }

    @Test fun `edit other user sends updated fields and never a password`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        model.edit(workerUser)
        assertFalse(model.state.value.isSelfEditing)
        assertTrue(model.state.value.canEditUsername)
        assertTrue(model.state.value.canChangeRole)
        assertTrue(model.state.value.canChangeStatus)

        model.onUsernameChange("carlos_novo")
        model.onDisplayNameChange("Carlos Silva")
        model.onRoleIdChange(1)
        model.onIsActiveChange(0)
        model.save()

        assertEquals(1, api.updates)
        assertEquals(101, api.lastUpdateId)
        assertNotNull(api.lastUpdateBody)
        assertEquals("carlos_novo", api.lastUpdateBody!!["username"]?.jsonPrimitive?.content)
        assertEquals("Carlos Silva", api.lastUpdateBody!!["display_name"]?.jsonPrimitive?.content)
        assertEquals("1", api.lastUpdateBody!!["role_id"]?.jsonPrimitive?.content)
        assertEquals("0", api.lastUpdateBody!!["is_active"]?.jsonPrimitive?.content)
        assertFalse("Update must never carry a password", api.lastUpdateBody!!.containsKey("password"))
    }

    @Test fun `reset password is for other rows, confirms first and shows the temporary once`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        // La propia fila no se restablece desde acá: la propia contraseña se cambia en el perfil.
        assertTrue(model.state.value.canResetPassword(workerUser))
        assertFalse(model.state.value.canResetPassword(adminUser))
        model.requestResetPassword(adminUser)
        assertNull(model.state.value.resetTarget)
        model.confirmResetPassword()
        assertEquals(0, api.resets)

        // Pedir no restablece: primero la confirmación, porque la actual deja de valer.
        model.requestResetPassword(workerUser)
        assertEquals(workerUser, model.state.value.resetTarget)
        assertEquals(0, api.resets)
        model.cancelResetPassword()
        assertNull(model.state.value.resetTarget)
        assertEquals(0, api.resets)

        api.writeResult = UserWriteResult.Saved(
            user = workerUser,
            temporaryPassword = "TempDoServidor123",
        )
        model.requestResetPassword(workerUser)
        model.confirmResetPassword()
        assertNull(model.state.value.resetTarget)
        assertEquals(1, api.resets)
        assertEquals(101, api.lastResetId)
        assertEquals("carlos", model.state.value.temporaryPassword?.username)
        assertEquals("TempDoServidor123", model.state.value.temporaryPassword?.password)

        // Cerrar el diálogo borra la temporal del estado.
        model.dismissTemporaryPassword()
        assertNull(model.state.value.temporaryPassword)
        assertFalse(model.state.value.toString().contains("TempDoServidor123"))
    }

    @Test fun `delete confirmation sequence prevents direct delete bypass`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        // 1. Assert that delete is not exposed as a public method on ViewModel
        val publicMethodNames = UsersViewModel::class.java.methods.map { it.name }
        assertFalse(
            "UsersViewModel must not expose a public delete method; delete must go through request/confirm sequence",
            publicMethodNames.contains("delete"),
        )

        // 2. Request delete: sets target, issues 0 deletes
        model.requestDelete(workerUser)
        assertEquals(workerUser, model.state.value.deleteTarget)
        assertEquals(0, api.deletes)

        // 3. Cancel delete: clears target, issues 0 deletes
        model.cancelDelete()
        assertNull(model.state.value.deleteTarget)
        assertEquals(0, api.deletes)

        // 4. Confirm delete without active target: issues 0 deletes
        model.confirmDelete()
        assertEquals(0, api.deletes)

        // 5. Request then confirm: issues exactly 1 delete
        model.requestDelete(workerUser)
        assertEquals(workerUser, model.state.value.deleteTarget)
        model.confirmDelete()
        assertNull(model.state.value.deleteTarget)
        assertEquals(1, api.deletes)
        assertEquals(101, api.lastDeleteId)
    }

    @Test fun `refusals and unreachable writes differ and successful writes reload`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()
        assertEquals(1, api.reads)

        model.onUsernameChange("novo")
        model.onDisplayNameChange("Nome")

        // Refusal 403
        api.writeResult = UserWriteResult.Refused(403)
        model.save()
        assertFalse(model.state.value.saving)
        assertEquals(UsersViewModel.REFUSED.resId, model.state.value.error?.resId)
        assertEquals(403, model.state.value.refusedStatus)

        // Unreachable transport
        api.writeResult = UserWriteResult.Unreachable
        model.onDisplayNameChange("Nome 2")
        model.save()
        assertFalse(model.state.value.saving)
        assertEquals(UsersViewModel.UNREACHABLE.resId, model.state.value.error?.resId)
        assertNull(model.state.value.refusedStatus)

        // Successful write reloads catalog
        api.writeResult = UserWriteResult.Saved(
            user(200, "novo", "Nome 2", 2, "Trabalhador", 1)
        )
        model.onDisplayNameChange("Nome 3")
        model.save()
        assertFalse(model.state.value.saving)
        assertNull(model.state.value.error)
        assertNull(model.state.value.refusedStatus)
        assertEquals(2, api.reads)
    }

    @Test fun `saved write sets success outcome, refused stays only on the inline error`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()
        model.onUsernameChange("novousuario")
        model.onDisplayNameChange("Novo")

        api.writeResult = UserWriteResult.Refused(400)
        model.save()
        // Una sola superficie: el error va en línea y el modal de resultado no se dispara.
        assertEquals(UsersViewModel.REFUSED.resId, model.state.value.error?.resId)
        assertNull(model.state.value.outcome)

        model.dismissOutcome()
        assertNull(model.state.value.outcome)

        api.writeResult = UserWriteResult.Saved(user(200, "novousuario", "Novo", 2, "Trabalhador", 1))
        model.save()
        val successOutcome = model.state.value.outcome
        assertNotNull(successOutcome)
        assertEquals(true, successOutcome?.isSuccess)
        assertEquals(UsersViewModel.CREATED.resId, successOutcome?.message?.resId)

        model.dismissOutcome()
        assertNull(model.state.value.outcome)
    }

    @Test fun `user with history cannot be deleted and delete is never requested`() {
        val historyUser = user(
            103, "historico", "Con Historia", 2, "Trabalhador", 0,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val api = UserAdminApi(rows = fixtureUsers + historyUser)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        assertFalse(model.state.value.canDelete(historyUser))
        model.requestDelete(historyUser)
        assertNull(model.state.value.deleteTarget)
        model.confirmDelete()
        assertEquals(0, api.deletes)
    }

    @Test fun `canDeleteDefinitive only for inactive user with history and not self`() {
        val inactiveHistory = user(
            103, "historico", "Con Historia", 2, "Trabalhador", 0,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val activeHistory = user(
            104, "activo", "Activo", 2, "Trabalhador", 1,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val api = UserAdminApi(rows = fixtureUsers + inactiveHistory + activeHistory)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        assertTrue(model.state.value.canDeleteDefinitive(inactiveHistory))
        assertFalse(model.state.value.canDeleteDefinitive(activeHistory))
        assertFalse(model.state.value.canDeleteDefinitive(inactiveUser))
        assertFalse(model.state.value.canDeleteDefinitive(adminUser))
        // La normal sigue cerrada para quien tiene historia.
        assertFalse(model.state.value.canDelete(inactiveHistory))

        // Un rol no administrador no puede ni pedirla.
        val workerApi = UserAdminApi(rows = fixtureUsers + inactiveHistory)
        val workerModel = viewModel(workerApi, role = "Trabalhador", userId = 101)
        workerModel.load()
        assertFalse(workerModel.state.value.canDeleteDefinitive(inactiveHistory))
        workerModel.requestDefinitiveDelete(inactiveHistory)
        assertNull(workerModel.state.value.definitiveDeleteTarget)
    }

    @Test fun `confirm definitive delete calls the definitive endpoint and reports success`() {
        val inactiveHistory = user(
            103, "historico", "Con Historia", 2, "Trabalhador", 0,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val api = UserAdminApi(rows = fixtureUsers + inactiveHistory)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        model.requestDefinitiveDelete(inactiveHistory)
        assertEquals(inactiveHistory, model.state.value.definitiveDeleteTarget)
        model.confirmDefinitiveDelete()

        assertEquals(1, api.definitiveDeletes)
        assertEquals(103, api.lastDefinitiveDeleteId)
        assertEquals(0, api.deletes)
        assertNull(model.state.value.definitiveDeleteTarget)
        val outcome = model.state.value.outcome
        assertNotNull(outcome)
        assertEquals(true, outcome?.isSuccess)
        assertEquals(R.string.users_definitive_deleted, outcome?.message?.resId)
        assertNull(model.state.value.error)
    }

    @Test fun `definitive delete refused with USER_MUST_BE_DEACTIVATED shows its message on a single surface`() {
        val inactiveHistory = user(
            103, "historico", "Con Historia", 2, "Trabalhador", 0,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val api = UserAdminApi(rows = fixtureUsers + inactiveHistory)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()
        // La lista lo trajo inactivo, pero el servidor lo ve activo: manda su código.
        api.writeResult = UserWriteResult.Refused(400, UsersRepository.USER_MUST_BE_DEACTIVATED_CODE)
        model.requestDefinitiveDelete(inactiveHistory)
        model.confirmDefinitiveDelete()

        assertEquals(1, api.definitiveDeletes)
        assertEquals(R.string.users_error_must_be_deactivated, model.state.value.error?.resId)
        assertEquals(400, model.state.value.refusedStatus)
        assertNull("El rechazo no debe duplicarse en el modal de resultado", model.state.value.outcome)
    }

    @Test fun `cancel definitive delete clears the target without calling the endpoint`() {
        val inactiveHistory = user(
            103, "historico", "Con Historia", 2, "Trabalhador", 0,
            hasHistory = true,
            historyCounts = AdminUserHistoryCounts(3, 2, 1, 6),
        )
        val api = UserAdminApi(rows = fixtureUsers + inactiveHistory)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()
        model.requestDefinitiveDelete(inactiveHistory)
        model.cancelDefinitiveDelete()
        assertNull(model.state.value.definitiveDeleteTarget)
        model.confirmDefinitiveDelete()
        assertEquals(0, api.definitiveDeletes)
    }

    @Test fun `delete refused with history shows detailed message on a single surface`() {
        val counts = AdminUserHistoryCounts(3, 2, 1, 6)
        val historyUser = user(103, "historico", "Con Historia", 2, "Trabalhador", 0)
        val api = UserAdminApi(rows = fixtureUsers + historyUser)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()
        // La fila llegó sin historia en el listado, pero el servidor la tiene: el 400 manda.
        api.writeResult = UserWriteResult.Refused(400, UsersRepository.USER_HAS_HISTORY_CODE, counts)
        model.requestDelete(historyUser)
        model.confirmDelete()

        assertEquals(1, api.deletes)
        val error = model.state.value.error
        assertEquals(R.string.users_error_has_history, error?.resId)
        assertEquals(listOf(3, 2, 1, 6), error?.args)
        assertEquals(400, model.state.value.refusedStatus)
        assertNull("El rechazo no debe duplicarse en el modal de resultado", model.state.value.outcome)
    }

    @Test fun `delete refused without history code stays generic and unreachable stays single-surface`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        api.writeResult = UserWriteResult.Refused(400)
        model.requestDelete(workerUser)
        model.confirmDelete()
        assertEquals(UsersViewModel.REFUSED.resId, model.state.value.error?.resId)
        assertNull(model.state.value.outcome)

        api.writeResult = UserWriteResult.Unreachable
        model.requestDelete(inactiveUser)
        model.confirmDelete()
        assertEquals(UsersViewModel.UNREACHABLE.resId, model.state.value.error?.resId)
        assertNull(model.state.value.outcome)
    }

    @Test fun `toggle sends inverted is_active flag`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        // Active user (isActive = 1) -> toggle sends 0
        model.toggle(workerUser)
        assertEquals(1, api.updates)
        assertEquals(101, api.lastUpdateId)
        assertEquals("0", api.lastUpdateBody!!["is_active"]?.jsonPrimitive?.content)

        // Inactive user (isActive = 0) -> toggle sends 1
        model.toggle(inactiveUser)
        assertEquals(2, api.updates)
        assertEquals(102, api.lastUpdateId)
        assertEquals("1", api.lastUpdateBody!!["is_active"]?.jsonPrimitive?.content)
    }

    @Test fun `newer load cancels an in-flight older user read`() {
        val api = UserAdminApi(rows = fixtureUsers)
        api.firstRead = CompletableDeferred()
        val model = viewModel(api, role = "Administrador", userId = 42)

        model.load()
        model.load()
        assertEquals(2, api.reads)
        assertEquals(fixtureUsers, model.state.value.users)

        // Resolving first read does not overwrite state
        api.firstRead!!.complete(listOf(user(999, "stale", "Stale", 2, "Trabalhador", 1)))
        assertEquals(fixtureUsers, model.state.value.users)
    }

    @Test fun `form changes clear errors and refused status`() {
        val api = UserAdminApi(rows = fixtureUsers)
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        model.onUsernameChange("user")
        model.onDisplayNameChange("Name")

        api.writeResult = UserWriteResult.Refused(400)
        model.save()
        assertEquals(400, model.state.value.refusedStatus)
        assertEquals(UsersViewModel.REFUSED.resId, model.state.value.error?.resId)

        model.onDisplayNameChange("Name Updated")
        assertNull(model.state.value.error)
        assertNull(model.state.value.refusedStatus)
    }

    @Test fun `unreachable read sets unreachable error and empty list`() {
        val api = UserAdminApi(rows = fixtureUsers)
        api.failRead = true
        val model = viewModel(api, role = "Administrador", userId = 42)
        model.load()

        assertFalse(model.state.value.loading)
        assertEquals(UsersViewModel.UNREACHABLE.resId, model.state.value.error?.resId)
        assertEquals(emptyList<AdminUserResponseUser>(), model.state.value.users)
    }

    private fun viewModel(
        api: UserAdminApi,
        role: String? = "Trabalhador",
        userId: Int? = 42,
    ) = UsersViewModel(
        UsersRepository(api),
        AuthRepository(UserProfileApi(role, userId), UserStore(), Json),
    )

    private fun user(
        id: Int,
        username: String,
        displayName: String,
        roleId: Int,
        roleName: String,
        active: Int,
        hasHistory: Boolean = false,
        historyCounts: AdminUserHistoryCounts = AdminUserHistoryCounts(0, 0, 0, 0),
    ) = AdminUserResponseUser(
        id, username, displayName, roleId, roleName, active, false, false, "now",
        hasHistory = hasHistory, historyCounts = historyCounts,
    )
}

private class UserAdminApi(var rows: List<AdminUserResponseUser> = emptyList()) : AdminApi {
    var reads = 0
    var creates = 0
    var updates = 0
    var deletes = 0
    var definitiveDeletes = 0
    var lastDefinitiveDeleteId: Int? = null
    var resets = 0
    var lastResetId: Int? = null
    var lastCreateBody: JsonObject? = null
    var lastUpdateBody: JsonObject? = null
    var lastUpdateId: Int? = null
    var lastDeleteId: Int? = null
    var firstRead: CompletableDeferred<List<AdminUserResponseUser>>? = null
    var failRead = false
    var writeResult: UserWriteResult = UserWriteResult.Saved(
        AdminUserResponseUser(10, "newuser", "New User", 2, "Trabalhador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0))
    )

    override suspend fun users(): Response<AdminUsersResponse> {
        reads++
        if (failRead) throw java.io.IOException("offline")
        val result = if (reads == 1 && firstRead != null) firstRead!!.await() else rows
        return Response.success(AdminUsersResponse(result))
    }

    override suspend fun createUser(body: JsonObject): Response<AdminUserResponse> {
        creates++
        lastCreateBody = body
        return userResponse()
    }

    override suspend fun updateUser(id: Int, body: JsonObject): Response<AdminUserResponse> {
        updates++
        lastUpdateId = id
        lastUpdateBody = body
        return userResponse()
    }

    override suspend fun resetUserPassword(id: Int): Response<AdminUserResponse> {
        resets++
        lastResetId = id
        return userResponse()
    }
    override suspend fun deleteUserDefinitive(id: Int): Response<JsonObject> {
        definitiveDeletes++
        lastDefinitiveDeleteId = id
        return when (val result = writeResult) {
            is UserWriteResult.Saved -> Response.success(JsonObject(emptyMap()))
            is UserWriteResult.Refused -> {
                val body = if (result.code != null) {
                    """{"error":"refused","code":"${result.code}"}"""
                } else {
                    ""
                }
                Response.error(result.status, body.toResponseBody(null))
            }
            UserWriteResult.Unreachable -> throw java.io.IOException("offline")
        }
    }
    override suspend fun deleteUser(id: Int): Response<Unit> {
        deletes++
        lastDeleteId = id
        return when (val result = writeResult) {
            is UserWriteResult.Saved -> Response.success(Unit)
            is UserWriteResult.Refused -> {
                val counts = result.historyCounts
                val body = if (result.code != null && counts != null) {
                    """{"error":"user has history","code":"${result.code}","history_counts":{"reports":${counts.reports},"massa_launches":${counts.massaLaunches},"salida_movements":${counts.salidaMovements},"total":${counts.total}}}"""
                } else {
                    ""
                }
                Response.error(result.status, body.toResponseBody(null))
            }
            UserWriteResult.Unreachable -> throw java.io.IOException("offline")
        }
    }
    override suspend fun deleteDriver(id: Int): Response<Unit> = Response.success(Unit)

    private fun userResponse(): Response<AdminUserResponse> = when (val result = writeResult) {
        is UserWriteResult.Saved -> Response.success(
            AdminUserResponse(
                result.user ?: rows.firstOrNull() ?: AdminUserResponseUser(1, "A", "B", 2, "Trabalhador", 1, false, false, "now", false, AdminUserHistoryCounts(0, 0, 0, 0)),
                temporaryPassword = result.temporaryPassword,
            )
        )
        is UserWriteResult.Refused -> Response.error(result.status, "".toResponseBody(null))
        UserWriteResult.Unreachable -> throw java.io.IOException("offline")
    }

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

private class UserProfileApi(
    var role: String?,
    var userId: Int?,
    var fail: Boolean = false,
) : AuthApi {
    var profileGate: CompletableDeferred<Unit>? = null

    override suspend fun profile(): Response<ProfileResponse> {
        profileGate?.await()
        if (fail) throw java.io.IOException("offline")
        val r = role ?: return Response.error(401, "".toResponseBody(null))
        val id = userId ?: return Response.error(401, "".toResponseBody(null))
        return Response.success(ProfileResponse(user = ProfileResponseUser(id, "admin", "Admin", r, false)))
    }
    override suspend fun login(body: LoginRequest): Response<LoginResponse> = error("unused")
    override suspend fun refresh(body: RefreshRequest): Response<RefreshResponse> = error("unused")
    override suspend fun logout(body: LogoutRequest): Response<Unit> = error("unused")
    override suspend fun me(): Response<ProfileResponse> = profile()
    override suspend fun updateProfile(body: UpdateProfileRequest): Response<ProfileResponse> = error("unused")
    override suspend fun changePassword(body: ChangePasswordRequest): Response<Unit> = error("unused")
    override suspend fun setupStatus(): Response<SetupStatusResponse> = error("unused")
    override suspend fun reauth(body: com.trindade.app.network.ReauthRequest): Response<Unit> = error("unused")
    override suspend fun register(body: RegisterRequest): Response<RegisterResponse> = error("unused")
}

private class UserStore : TokenStore {
    override fun accessToken() = "token"
    override fun refreshToken() = "refresh"
    override fun role() = null
    override fun save(accessToken: String, refreshToken: String) = Unit
    override fun saveRole(role: String) = Unit
    override fun clear() = Unit
}
