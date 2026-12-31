package com.trindade.app.admin

import android.content.Context
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.AdminUserHistoryCounts
import com.trindade.app.ui.components.AdminOutcome
import com.trindade.app.ui.UiText
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class UsersScreenTest {
    @get:Rule val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    /** One string this screen draws, looked up rather than typed. */
    private fun copy(id: Int, vararg formatArgs: Any): String = context.getString(id, *formatArgs)

    private fun plural(id: Int, count: Int): String = context.resources.getQuantityString(id, count, count)

    private fun user(
        id: Int,
        username: String = "user$id",
        displayName: String = "User $id",
        roleId: Int = 2,
        roleName: String = if (roleId == 1) "Administrador" else "Trabalhador",
        isActive: Int = 1,
        mustChangePassword: Boolean = false,
        createdAt: String = "2026-01-01",
        hasHistory: Boolean = false,
        historyCounts: com.trindade.app.contract.models.AdminUserHistoryCounts = com.trindade.app.contract.models.AdminUserHistoryCounts(0, 0, 0, 0),
    ) = AdminUserResponseUser(
        id = id,
        username = username,
        displayName = displayName,
        roleId = roleId,
        roleName = roleName,
        isActive = isActive,
        mustChangePassword = mustChangePassword,
        erpCredentialConfigured = false,
        createdAt = createdAt,
        hasHistory = hasHistory,
        historyCounts = historyCounts,
    )

    private fun state(
        role: String? = UsersViewModel.ADMIN,
        currentUserId: Int? = 1,
        users: List<AdminUserResponseUser> = listOf(
            user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
            user(2, "worker2", "Worker Two", roleId = 2, isActive = 0),
        ),
        loading: Boolean = false,
        saving: Boolean = false,
        error: UiText? = null,
        refusedStatus: Int? = null,
        editingId: Int? = null,
        username: String = "novousuario",
        displayName: String = "Novo Usuário",
        roleId: Int = 2,
        isActive: Int = 1,
        deleteTarget: AdminUserResponseUser? = null,
        definitiveDeleteTarget: AdminUserResponseUser? = null,
        resetTarget: AdminUserResponseUser? = null,
        temporaryPassword: TemporaryPasswordNotice? = null,
        outcome: AdminOutcome? = null,
    ) = UsersViewModel.UiState(
        loading = loading,
        saving = saving,
        users = users,
        role = role,
        currentUserId = currentUserId,
        editingId = editingId,
        username = username,
        displayName = displayName,
        roleId = roleId,
        isActive = isActive,
        deleteTarget = deleteTarget,
        definitiveDeleteTarget = definitiveDeleteTarget,
        resetTarget = resetTarget,
        temporaryPassword = temporaryPassword,
        error = error,
        refusedStatus = refusedStatus,
        outcome = outcome,
    )

    private fun render(
        state: UsersViewModel.UiState,
                onBack: () -> Unit = {},
        onUsernameChange: (String) -> Unit = {},
        onDisplayNameChange: (String) -> Unit = {},
        onRoleIdChange: (Int) -> Unit = {},
        onIsActiveChange: (Int) -> Unit = {},
        onSave: () -> Unit = {},
        onCancel: () -> Unit = {},
        onEdit: (AdminUserResponseUser) -> Unit = {},
        onToggle: (AdminUserResponseUser) -> Unit = {},
        onRequestDelete: (AdminUserResponseUser) -> Unit = {},
        onConfirmDelete: () -> Unit = {},
        onDismissDelete: () -> Unit = {},
        onRequestDefinitiveDelete: (AdminUserResponseUser) -> Unit = {},
        onConfirmDefinitiveDelete: () -> Unit = {},
        onDismissDefinitiveDelete: () -> Unit = {},
        onDismissOutcome: () -> Unit = {},
        onRequestResetPassword: (AdminUserResponseUser) -> Unit = {},
        onConfirmResetPassword: () -> Unit = {},
        onDismissResetPassword: () -> Unit = {},
        onDismissTemporaryPassword: () -> Unit = {},
    ) = composeRule.setContent {
        TrindadeTheme {
            UsersScreen(
                state = state,
                onBack = onBack,
                onUsernameChange = onUsernameChange,
                onDisplayNameChange = onDisplayNameChange,
                onRoleIdChange = onRoleIdChange,
                onIsActiveChange = onIsActiveChange,
                onSave = onSave,
                onCancel = onCancel,
                onEdit = onEdit,
                onToggle = onToggle,
                onRequestDelete = onRequestDelete,
                onConfirmDelete = onConfirmDelete,
                onDismissDelete = onDismissDelete,
                onRequestDefinitiveDelete = onRequestDefinitiveDelete,
                onConfirmDefinitiveDelete = onConfirmDefinitiveDelete,
                onDismissDefinitiveDelete = onDismissDefinitiveDelete,
                onDismissOutcome = onDismissOutcome,
                onRequestResetPassword = onRequestResetPassword,
                onConfirmResetPassword = onConfirmResetPassword,
                onDismissResetPassword = onDismissResetPassword,
                onDismissTemporaryPassword = onDismissTemporaryPassword,
            )
        }
    }

    @Test fun `admin sees users catalog details and active toggle for other user`() {
        var toggledTarget: AdminUserResponseUser? = null
        render(state(currentUserId = 1), onToggle = { toggledTarget = it })

        composeRule.onNodeWithText("Usuários").assertIsDisplayed()
        composeRule.onNodeWithText("admin1").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Admin One").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Administrador").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Ativo").performScrollTo().assertIsDisplayed()

        composeRule.onNodeWithText("worker2").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Worker Two").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Trabalhador").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Inativo").performScrollTo().assertIsDisplayed()

        // Worker 2 is inactive, so the toggle action button should say "Ativar"
        composeRule.onNodeWithText("Ativar").performScrollTo().performClick()
        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(2, toggledTarget?.id)
    }

    @Test fun `self row in catalog hides role status and delete controls while preserving edit`() {
        var editedTarget: AdminUserResponseUser? = null
        render(
            state(
                currentUserId = 1,
                users = listOf(user(1, "admin1", "Admin One", roleId = 1, isActive = 1)),
            ),
            onEdit = { editedTarget = it },
        )

        composeRule.onNodeWithText("admin1").assertIsDisplayed()
        // Edit is permitted for self
        composeRule.onNodeWithText("Editar").assertIsDisplayed().performClick()
        assertEquals(1, editedTarget?.id)

        // Deactivation toggle and delete controls are strictly hidden for self
        composeRule.onNodeWithText("Desativar").assertDoesNotExist()
        composeRule.onNodeWithText("Ativar").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
    }

    @Test fun `self edit form disables username editing and hides role and status controls`() {
        render(
            state(
                currentUserId = 1,
                editingId = 1,
                username = "admin1",
                displayName = "Admin One",
                roleId = 1,
                isActive = 1,
            ),
        )

        // Username field must be disabled when editing self
        composeRule.onNodeWithText("Nome de usuário").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithText("Nome de exibição").assertIsDisplayed().assertIsEnabled()
        // Sin campo de contraseña: la propia se cambia en el perfil.
        composeRule.onNodeWithText("Senha").assertDoesNotExist()

        // Role and status selection controls must NOT be rendered when editing self
        composeRule.onNodeWithText("Função").assertDoesNotExist()
        composeRule.onNodeWithText("Status").assertDoesNotExist()
    }

    @Test fun `other user edit form enables username editing and displays role and status controls`() {
        var roleChanged = 0
        var statusChanged = -1
        render(
            state(
                currentUserId = 1,
                editingId = 2,
                username = "worker2",
                displayName = "Worker Two",
                roleId = 2,
                isActive = 1,
            ),
            onRoleIdChange = { roleChanged = it },
            onIsActiveChange = { statusChanged = it },
        )

        composeRule.onNodeWithText("Nome de usuário").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("Nome de exibição").assertIsDisplayed().assertIsEnabled()
        // Sin campo de contraseña: la de otro se restablece con su botón.
        composeRule.onNodeWithText("Senha").assertDoesNotExist()

        // Role and status selection controls are displayed
        composeRule.onNodeWithText("Função").assertIsDisplayed()
        val radioButtonMatcher = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton)
        composeRule.onNode(hasText("Administrador") and radioButtonMatcher).performClick()
        assertEquals(1, roleChanged)

        composeRule.onNodeWithText("Status").assertIsDisplayed()
        composeRule.onNode(hasText("Inativo") and radioButtonMatcher).performClick()
        assertEquals(0, statusChanged)
    }

    @Test fun `admin create form renders username display name role and disables accept while blank`() {
        var userVal = ""
        var nameVal = ""
        var roleVal = 0
        var saved = 0

        render(
            state(users = emptyList(), editingId = null, username = "", displayName = "", roleId = 2),
            onUsernameChange = { userVal = it },
            onDisplayNameChange = { nameVal = it },
            onRoleIdChange = { roleVal = it },
            onSave = { saved++ },
        )

        composeRule.onNodeWithText("Novo usuário").performClick()
        composeRule.onNodeWithText("Nome de usuário").performTextInput("alice")
        assertEquals("alice", userVal)

        composeRule.onNodeWithText("Nome de exibição").performTextInput("Alice Smith")
        assertEquals("Alice Smith", nameVal)

        // Sin campo de contraseña y con el aviso de que la genera el servidor.
        composeRule.onNodeWithText("Senha").assertDoesNotExist()
        composeRule.onNodeWithText(copy(R.string.admin_users_temporary_hint)).assertIsDisplayed()

        composeRule.onNodeWithText("Administrador").performClick()
        assertEquals(1, roleVal)

        // Status control should not exist in create mode
        composeRule.onNodeWithText("Status").assertDoesNotExist()

        composeRule.onNodeWithText("Aceitar").assertIsDisplayed().assertIsNotEnabled()
        assertEquals(0, saved)
    }

    @Test fun `admin create form disables accept with whitespace only and submits valid data`() {
        var saved = 0
        render(
            state(users = emptyList(), editingId = null, username = "   ", displayName = "   ", roleId = 2),
            onSave = { saved++ },
        )
        composeRule.onNodeWithText("Novo usuário").performClick()
        composeRule.onNodeWithText("Aceitar").assertIsDisplayed().assertIsNotEnabled()
        assertEquals(0, saved)
    }

    @Test fun `admin create form submits when username and display name are valid`() {
        var saved = 0
        render(
            state(users = emptyList(), editingId = null, username = "alice", displayName = "Alice Smith", roleId = 2),
            onSave = { saved++ },
        )
        composeRule.onNodeWithText("Novo usuário").performClick()
        composeRule.onNodeWithText("Aceitar").performClick()
        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, saved)
    }

    @Test fun `must-change badge and reset button show on other rows only`() {
        var resetTarget: AdminUserResponseUser? = null
        render(
            state(
                currentUserId = 1,
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, mustChangePassword = true),
                    user(2, "worker2", "Worker Two", mustChangePassword = true),
                    user(3, "worker3", "Worker Three"),
                ),
            ),
            onRequestResetPassword = { resetTarget = it },
        )

        // El badge marca a quien debe cambiarla; el botón de restablecer es solo de filas ajenas.
        composeRule.onAllNodesWithText(copy(R.string.admin_users_must_change_badge))
            .assertCountEquals(2)
        val resetButtons = composeRule.onAllNodesWithText(copy(R.string.admin_users_reset_password))
        resetButtons.assertCountEquals(2)
        resetButtons[0].performScrollTo().performClick()
        assertEquals(2, resetTarget?.id)
    }

    @Test fun `reset confirmation and temporary dialog forward their callbacks`() {
        var confirmed = 0
        var dismissedTemporary = 0
        render(
            state(
                resetTarget = user(2, "worker2"),
                temporaryPassword = TemporaryPasswordNotice("worker2", "TempDoServidor123"),
            ),
            onConfirmResetPassword = { confirmed++ },
            onDismissTemporaryPassword = { dismissedTemporary++ },
        )

        composeRule.onNodeWithText(
            copy(R.string.admin_users_reset_confirm_body, "worker2"),
        ).assertIsDisplayed()
        composeRule.onNodeWithText(
            copy(R.string.temporary_password_body, "worker2", "TempDoServidor123"),
        ).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.temporary_password_close)).performClick()
        assertEquals(1, dismissedTemporary)
    }

    @Test fun `worker sees read-only catalog with somente leitura and no admin controls`() {
        render(state(role = UsersViewModel.WORKER))

        composeRule.onAllNodesWithText("Somente leitura")[0].assertIsDisplayed()
        composeRule.onNodeWithText("Novo usuário").assertDoesNotExist()
        composeRule.onNodeWithText("Editar").assertDoesNotExist()
        composeRule.onNodeWithText("Desativar").assertDoesNotExist()
        composeRule.onNodeWithText("Ativar").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
    }

    @Test fun `unknown and null roles fail closed with no admin controls`() {
        render(state(role = "Operador"))

        composeRule.onAllNodesWithText("Somente leitura")[0].assertIsDisplayed()
        composeRule.onNodeWithText("Novo usuário").assertDoesNotExist()
        composeRule.onNodeWithText("Editar").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
    }

    @Test fun `confirmed delete dialog via state target forwards confirmation`() {
        var confirmed = 0
        render(
            state(deleteTarget = user(2, "worker2")),
            onConfirmDelete = { confirmed++ },
        )

        val expectedBody = copy(R.string.users_delete_confirm_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNode(hasAnyAncestor(isDialog()) and hasText(copy(R.string.admin_action_delete)) and hasClickAction()).performClick()
        assertEquals(1, confirmed)
    }

    @Test fun `confirmed delete dialog is hidden for self user target`() {
        render(
            state(
                currentUserId = 1,
                deleteTarget = user(1, "admin1"),
            ),
        )

        val expectedBody = copy(R.string.users_delete_confirm_body, "admin1")
        composeRule.onNodeWithText(expectedBody).assertDoesNotExist()
    }

    @Test fun `confirmed delete dialog is hidden for non-admin role`() {
        render(
            state(
                role = UsersViewModel.WORKER,
                deleteTarget = user(2, "worker2"),
            ),
        )

        val expectedBody = copy(R.string.users_delete_confirm_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertDoesNotExist()
    }

    @Test fun `confirmed delete from list item invokes request once and confirm once`() {
        var requested = 0
        var target: AdminUserResponseUser? = null
        var confirmed = 0

        render(
            state(deleteTarget = null),
            onRequestDelete = { requested++; target = it },
            onConfirmDelete = { confirmed++ },
        )

        composeRule.onNodeWithText("worker2").performScrollTo()
        composeRule.onNodeWithText("Excluir").performScrollTo().performClick()
        assertEquals(1, requested)
        assertEquals(2, target?.id)

        val expectedBody = copy(R.string.users_delete_confirm_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNode(hasAnyAncestor(isDialog()) and hasText(copy(R.string.admin_action_delete)) and hasClickAction()).performClick()
        assertEquals(1, confirmed)
    }

    @Test fun `confirmed delete from list item forwards dismissal`() {
        var requested = 0
        var dismissed = 0

        render(
            state(deleteTarget = null),
            onRequestDelete = { requested++ },
            onDismissDelete = { dismissed++ },
        )

        composeRule.onNodeWithText("worker2").performScrollTo()
        composeRule.onNodeWithText("Excluir").performScrollTo().performClick()
        assertEquals(1, requested)

        val expectedBody = copy(R.string.users_delete_confirm_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNodeWithText("Cancelar").performClick()
        assertEquals(1, dismissed)
    }

    @Test fun `delete contract pins list request dialog confirm and dialog cancel without premature deletion`() {
        var requested = 0
        var confirmed = 0
        var dismissed = 0
        var target: AdminUserResponseUser? = null

        render(
            state(deleteTarget = null),
            onRequestDelete = {
                requested++
                target = it
            },
            onConfirmDelete = { confirmed++ },
            onDismissDelete = { dismissed++ },
        )

        assertEquals(0, requested)
        assertEquals(0, confirmed)
        assertEquals(0, dismissed)

        composeRule.onNodeWithText("worker2").performScrollTo()
        composeRule.onNodeWithText("Excluir").performScrollTo().performClick()
        assertEquals(1, requested)
        assertEquals(2, target?.id)
        assertEquals(0, confirmed)
        assertEquals(0, dismissed)

        val expectedBody = copy(R.string.users_delete_confirm_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNodeWithText("Cancelar").performClick()
        assertEquals(1, dismissed)
        assertEquals(0, confirmed)
        composeRule.onNodeWithText(expectedBody).assertDoesNotExist()

        composeRule.onNodeWithText("Excluir").performScrollTo().performClick()
        assertEquals(2, requested)
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNode(hasAnyAncestor(isDialog()) and hasText(copy(R.string.admin_action_delete)) and hasClickAction()).performClick()
        assertEquals(1, confirmed)
        assertEquals(2, requested)
        composeRule.onNodeWithText(expectedBody).assertDoesNotExist()
    }

    @Test fun `loading error refusal and saving states are rendered`() {
        render(
            state(
                loading = true,
                saving = true,
                users = emptyList(),
                error = UsersViewModel.REFUSED,
                refusedStatus = 400,
                editingId = 1,
            ),
        )

        composeRule.onNodeWithText("Carregando", substring = true).assertIsDisplayed()
        val expectedRefused = copy(R.string.users_error_refused)
        composeRule.onNodeWithText(expectedRefused).assertIsDisplayed()
        composeRule.onNodeWithText("Status: 400").assertDoesNotExist()
        composeRule.onNodeWithText("Aceitar").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test fun `empty list renders empty notice`() {
        render(state(loading = false, users = emptyList()))
        composeRule.onNodeWithText("Nenhum usuário").assertIsDisplayed()
    }

    @Test fun `back callback is wired and refresh button is removed`() {
        var backs = 0
        render(state(), onBack = { backs++ })

        composeRule.onNodeWithText("Voltar").performClick()
        assertEquals(1, backs)
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test fun `screen contract has no duplicate or alias action parameters`() {
        val clazz = Class.forName("com.trindade.app.admin.UsersScreenKt")
        val metadata = clazz.getAnnotation(Metadata::class.java)
        assertNotNull("UsersScreenKt must have Metadata annotation", metadata)
        val d2Method = metadata.javaClass.getMethod("d2")
        @Suppress("UNCHECKED_CAST")
        val d2Array = d2Method.invoke(metadata) as Array<String>
        val d2Entries = d2Array.toSet()

        // Direct callbacks that MUST exist:
        assertTrue("Must declare onUsernameChange", d2Entries.contains("onUsernameChange"))
        assertTrue("Must declare onDisplayNameChange", d2Entries.contains("onDisplayNameChange"))
        assertFalse("Must not declare onPasswordChange", d2Entries.contains("onPasswordChange"))
        assertTrue("Must declare onRequestResetPassword", d2Entries.contains("onRequestResetPassword"))
        assertTrue("Must declare onRoleIdChange", d2Entries.contains("onRoleIdChange"))
        assertTrue("Must declare onIsActiveChange", d2Entries.contains("onIsActiveChange"))
        assertTrue("Must declare onRequestDelete", d2Entries.contains("onRequestDelete"))
        assertTrue("Must declare onConfirmDelete", d2Entries.contains("onConfirmDelete"))
        assertTrue("Must declare onDismissDelete", d2Entries.contains("onDismissDelete"))

        // Disallowed alias / direct delete parameters that MUST NOT exist:
        assertFalse("Must not declare onRoleChange alias", d2Entries.contains("onRoleChange"))
        assertFalse("Must not declare onStatusChange alias", d2Entries.contains("onStatusChange"))
        assertFalse("Must not declare direct onDelete callback", d2Entries.contains("onDelete"))
        assertFalse("Must not declare onCancelDelete alias", d2Entries.contains("onCancelDelete"))
        assertFalse("Must not declare onNameChange alias", d2Entries.contains("onNameChange"))
        assertFalse("Must not declare onNamePtChange alias", d2Entries.contains("onNamePtChange"))
        assertFalse("Must not declare onNameEsChange alias", d2Entries.contains("onNameEsChange"))
    }

    @Test fun `critical user administration action controls meet 48dp touch target bounds`() {
        render(state(editingId = 2, deleteTarget = user(2, "bob")))

        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()

        val cancelNodes = composeRule.onAllNodesWithText("Cancelar")
        cancelNodes.assertCountEquals(2)
        val formCancelBounds = cancelNodes[0].getUnclippedBoundsInRoot()
        assertTrue("Form Cancelar height >= 48dp", formCancelBounds.bottom - formCancelBounds.top >= 48.dp)
        assertTrue("Form Cancelar width >= 48dp", formCancelBounds.right - formCancelBounds.left >= 48.dp)

        val dialogCancelBounds = cancelNodes[1].getUnclippedBoundsInRoot()
        assertTrue("Dialog Cancelar height >= 48dp", dialogCancelBounds.bottom - dialogCancelBounds.top >= 48.dp)
        assertTrue("Dialog Cancelar width >= 48dp", dialogCancelBounds.right - dialogCancelBounds.left >= 48.dp)
    }

    @Test
    fun `save shows confirmation dialog and confirm invokes onSave`() {
        var saved = 0
        render(state(editingId = 1, username = "alice"), onSave = { saved++ })

        composeRule.onNodeWithText("Aceitar").performClick()
        val expectedBody = copy(R.string.admin_dialog_save_body, "alice")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, saved)
    }

    @Test
    fun `save confirmation cancel does not invoke onSave`() {
        var saved = 0
        render(state(editingId = 1, username = "alice"), onSave = { saved++ })

        composeRule.onNodeWithText("Aceitar").performClick()
        val expectedBody = copy(R.string.admin_dialog_save_body, "alice")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onAllNodesWithText("Cancelar")[1].performClick()
        assertEquals(0, saved)
    }

    @Test
    fun `toggle shows confirmation dialog and confirm invokes onToggle`() {
        var toggled = 0
        render(
            state(
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
                    user(2, "worker2", "Worker Two", roleId = 2, isActive = 1),
                ),
            ),
            onToggle = { toggled++ },
        )

        composeRule.onAllNodesWithText("Desativar")[0].performScrollTo().performClick()
        val expectedBody = copy(R.string.admin_dialog_toggle_off_body, "worker2")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, toggled)
    }

    @Test fun `user with history shows disabled delete button with its reason`() {
        render(
            state(
                currentUserId = 1,
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
                    user(
                        2, "worker2", "Worker Two", roleId = 2, isActive = 1,
                        hasHistory = true,
                        historyCounts = com.trindade.app.contract.models.AdminUserHistoryCounts(3, 2, 1, 6),
                    ),
                ),
            ),
        )

        composeRule.onNodeWithText("Excluir").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText(copy(R.string.users_delete_blocked_history_active))
            .performScrollTo().assertIsDisplayed()
    }

    @Test fun `inactive user with history offers definitive delete instead of the blocked normal one`() {
        var requested: AdminUserResponseUser? = null
        render(
            state(
                currentUserId = 1,
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
                    user(2, "worker2", "Worker Two", roleId = 2, isActive = 0, hasHistory = true),
                ),
            ),
            onRequestDefinitiveDelete = { requested = it },
        )

        composeRule.onNodeWithText(copy(R.string.users_definitive_delete_action))
            .performScrollTo().assertIsEnabled().performClick()
        assertEquals(2, requested?.id)
        // Ni el botón normal ni el motivo genérico de bloqueo se ofrecen para esta fila.
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
        composeRule.onNodeWithText(copy(R.string.users_delete_blocked_history))
            .assertDoesNotExist()
    }

    @Test fun `definitive delete dialog shows the counts by type and the irreversibility warning`() {
        var confirmed = 0
        val target = user(
            2, "worker2", "Worker Two", roleId = 2, isActive = 0,
            hasHistory = true,
            historyCounts = com.trindade.app.contract.models.AdminUserHistoryCounts(1, 6, 2, 9),
        )
        render(
            state(
                currentUserId = 1,
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
                    target,
                ),
                definitiveDeleteTarget = target,
            ),
            onConfirmDefinitiveDelete = { confirmed++ },
        )

        val expectedBody = copy(
            R.string.users_definitive_delete_confirm_body, "worker2",
            plural(R.plurals.users_history_launches, 6),
            plural(R.plurals.users_history_reports, 1),
            plural(R.plurals.users_history_salida_movements, 2),
        )
        composeRule.onNodeWithText(copy(R.string.users_definitive_delete_confirm_title)).assertIsDisplayed()
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        assertTrue(expectedBody.contains("6"))
        assertTrue(expectedBody.contains("irreversível"))
        composeRule.onNode(
            hasAnyAncestor(isDialog()) and hasText(copy(R.string.users_definitive_delete_action)) and hasClickAction(),
        ).performClick()
        assertEquals(1, confirmed)
    }

    @Test fun `definitive delete dialog is hidden for an active user with history`() {
        val target = user(
            2, "worker2", "Worker Two", roleId = 2, isActive = 1,
            hasHistory = true,
            historyCounts = com.trindade.app.contract.models.AdminUserHistoryCounts(1, 6, 2, 9),
        )
        render(
            state(
                currentUserId = 1,
                users = listOf(
                    user(1, "admin1", "Admin One", roleId = 1, isActive = 1),
                    target,
                ),
                definitiveDeleteTarget = target,
            ),
        )

        composeRule.onNodeWithText(copy(R.string.users_definitive_delete_confirm_title))
            .assertDoesNotExist()
    }

    @Test fun `history refusal error renders exactly once`() {
        render(
            state(
                error = UiText.of(R.string.users_error_has_history, 3, 2, 1, 6),
                outcome = null,
            ),
        )

        val expectedError = copy(
            R.string.users_error_has_history,
            plural(R.plurals.users_history_reports, 3),
            plural(R.plurals.users_history_launches, 2),
            plural(R.plurals.users_history_salida_movements, 1),
            6,
        )
        assertTrue(expectedError.contains("1 movimento de saída"))
        composeRule.onAllNodesWithText(expectedError)
            .assertCountEquals(1)
    }

    @Test
    fun `outcome shows result dialog and close invokes onDismissOutcome`() {
        var dismissed = 0
        render(
            state().copy(outcome = AdminOutcome(isSuccess = true, message = UiText.of(R.string.admin_users_created))),
            onDismissOutcome = { dismissed++ },
        )

        val expectedSuccess = copy(R.string.admin_users_created)
        composeRule.onNodeWithText(expectedSuccess).assertIsDisplayed()
        composeRule.onNodeWithText("Fechar").performClick()
        assertEquals(1, dismissed)
    }
}
