package com.trindade.app.admin

import android.content.Context
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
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
import com.trindade.app.contract.models.AdminCategoryResponseCategory
import com.trindade.app.ui.components.AdminOutcome
import com.trindade.app.ui.UiText
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CategoriesScreenTest {
    @get:Rule val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    /** One string this screen draws, looked up rather than typed. */
    private fun copy(id: Int, vararg formatArgs: Any): String = context.getString(id, *formatArgs)

    private fun category(
        id: Int,
        namePt: String = "Categoria $id",
        nameEs: String = "Categoría $id",
        categoryType: AdminCategoryResponseCategory.CategoryType = AdminCategoryResponseCategory.CategoryType.temperature,
        sortOrder: Int = id,
        isActive: Int = 1,
    ) = AdminCategoryResponseCategory(
        id = id,
        parentCategoryId = null,
        namePt = namePt,
        nameEs = nameEs,
        categoryType = categoryType,
        sortOrder = sortOrder,
        isActive = isActive,
        createdAt = "2026-01-01",
    )

    private fun state(
        role: String? = CategoriesViewModel.ADMIN,
        categories: List<AdminCategoryResponseCategory> = listOf(
            category(1, "Temperatura Câmara", "Temperatura Cámara", AdminCategoryResponseCategory.CategoryType.temperature, 1),
            category(2, "Higiene Check", "Higiene Check", AdminCategoryResponseCategory.CategoryType.check, 2, isActive = 0),
        ),
        loading: Boolean = false,
        saving: Boolean = false,
        error: UiText? = null,
        refusedStatus: Int? = null,
        editingId: Int? = null,
        namePt: String = "Nova Categoria",
        nameEs: String = "Nueva Categoría",
        isSpanish: Boolean = false,
        deleteTarget: AdminCategoryResponseCategory? = null,
    ) = CategoriesViewModel.UiState(
        loading = loading,
        saving = saving,
        categories = categories,
        role = role,
        currentUserId = 1,
        editingId = editingId,
        namePt = namePt,
        nameEs = nameEs,
        categoryType = CategoriesViewModel.CHECK,
        sortOrder = "0",
        deleteTarget = deleteTarget,
        isSpanish = isSpanish,
        error = error,
        refusedStatus = refusedStatus,
    )

    private fun render(
        state: CategoriesViewModel.UiState,
        onBack: () -> Unit = {},
        onNameChange: (String) -> Unit = {},
        onNamePtChange: (String) -> Unit = {},
        onNameEsChange: (String) -> Unit = {},
        onCategoryTypeChange: (String) -> Unit = {},
        onSortOrderChange: (String) -> Unit = {},
        onSave: () -> Unit = {},
        onCancel: () -> Unit = {},
        onEdit: (AdminCategoryResponseCategory) -> Unit = {},
        onToggle: (AdminCategoryResponseCategory) -> Unit = {},
        onRequestDelete: (AdminCategoryResponseCategory) -> Unit = {},
        onConfirmDelete: () -> Unit = {},
        onDismissDelete: () -> Unit = {},
        onDismissOutcome: () -> Unit = {},
    ) = composeRule.setContent {
        TrindadeTheme {
            CategoriesScreen(
                state = state,
                onBack = onBack,
                onNameChange = onNameChange,
                onNamePtChange = onNamePtChange,
                onNameEsChange = onNameEsChange,
                onCategoryTypeChange = onCategoryTypeChange,
                onSortOrderChange = onSortOrderChange,
                onSave = onSave,
                onCancel = onCancel,
                onEdit = onEdit,
                onToggle = onToggle,
                onRequestDelete = onRequestDelete,
                onConfirmDelete = onConfirmDelete,
                onDismissDelete = onDismissDelete,
                onDismissOutcome = onDismissOutcome,
            )
        }
    }

    @Test fun `admin sees category details type order and active toggle`() {
        var toggled = 0
        render(state(), onToggle = { toggled++ })

        composeRule.onNodeWithText("Temperatura Câmara").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Temperatura").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Ordem: 1").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Ativa").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Inativa").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Desativar").performScrollTo().performClick()
        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, toggled)
    }

    @Test fun `admin create form is locale-sensitive and captures category type and order`() {
        var typeChanged = ""
        var saved = 0

        render(
            state(categories = emptyList()),
            onCategoryTypeChange = { typeChanged = it },
            onSave = { saved++ },
        )

        composeRule.onNodeWithText("Nova categoria").performClick()
        composeRule.onNodeWithText("Português").assertIsDisplayed()
        composeRule.onNodeWithText("Español").assertDoesNotExist()
        composeRule.onNodeWithText("Tipo").assertIsDisplayed()
        composeRule.onNodeWithText("Ordem").assertIsDisplayed()

        composeRule.onNodeWithText("Temperatura").performClick()
        assertEquals(CategoriesViewModel.TEMPERATURE, typeChanged)

        composeRule.onNodeWithText("Aceitar").performClick()
        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, saved)
    }

    @Test fun `admin create form disables accept while the trimmed category name is empty`() {
        render(state(categories = emptyList(), namePt = "   ", nameEs = "   "))
        composeRule.onNodeWithText("Nova categoria").performClick()
        composeRule.onNodeWithText("Aceitar").assertIsDisplayed().assertIsNotEnabled()
    }

    @Test fun `create name field invokes only onNameChange and not edit callbacks`() {
        var createChanges = 0
        var ptChanges = 0
        var esChanges = 0
        render(
            state(categories = emptyList()),
            onNameChange = { createChanges++ },
            onNamePtChange = { ptChanges++ },
            onNameEsChange = { esChanges++ },
        )
        composeRule.onNodeWithText("Nova categoria").performClick()
        composeRule.onNodeWithText("Português").performTextInput("X")

        assertEquals(1, createChanges)
        assertEquals(0, ptChanges)
        assertEquals(0, esChanges)
    }

    @Test fun `admin create form in spanish exposes spanish name`() {
        render(state(isSpanish = true, categories = emptyList()))
        composeRule.onNodeWithText("Nova categoria").performClick()
        composeRule.onNodeWithText("Español").assertIsDisplayed()
        composeRule.onNodeWithText("Português").assertDoesNotExist()
    }

    @Test fun `admin edit form exposes both names and wires actions`() {
        var saved = 0
        var cancelled = 0
        render(
            state(editingId = 1, isSpanish = false),
            onSave = { saved++ },
            onCancel = { cancelled++ },
        )
        composeRule.onNodeWithText("Português").assertIsDisplayed()
        composeRule.onNodeWithText("Español").assertIsDisplayed()
        composeRule.onNodeWithText("Aceitar").performClick()
        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, saved)
        composeRule.onNodeWithText("Cancelar").performClick()
        assertEquals(1, cancelled)
    }

    @Test fun `worker sees read-only catalog with somente leitura and no admin controls`() {
        var edits = 0
        render(
            state(role = CategoriesViewModel.WORKER),
            onEdit = { edits++ },
        )

        composeRule.onNodeWithText("Temperatura Câmara").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Somente leitura").assertCountEquals(2)
        composeRule.onNodeWithText("Nova categoria").assertDoesNotExist()
        composeRule.onNodeWithText("Editar").assertDoesNotExist()
        composeRule.onNodeWithText("Desativar").assertDoesNotExist()
        composeRule.onNodeWithText("Ativar").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
        assertEquals(0, edits)
    }

    @Test fun `unknown role fails closed with no admin controls`() {
        render(state(role = "Gerente"))

        composeRule.onNodeWithText("Temperatura Câmara").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Somente leitura").assertCountEquals(2)
        composeRule.onNodeWithText("Nova categoria").assertDoesNotExist()
        composeRule.onNodeWithText("Editar").assertDoesNotExist()
        composeRule.onNodeWithText("Desativar").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir").assertDoesNotExist()
    }

    @Test fun `confirmed delete dialog via state target forwards confirmation`() {
        var confirmed = 0
        var dismissed = 0
        render(
            state(deleteTarget = category(1, "Temperatura Câmara")),
            onConfirmDelete = { confirmed++ },
            onDismissDelete = { dismissed++ },
        )
        val expectedBody = copy(R.string.admin_dialog_delete_body, "Temperatura Câmara")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNode(hasAnyAncestor(isDialog()) and hasText(copy(R.string.admin_action_delete)) and hasClickAction()).performClick()
        assertEquals(1, confirmed)
        assertEquals(0, dismissed)
    }

    @Test fun `confirmed delete from list item forwards dismissal`() {
        var requested = 0
        var dismissed = 0
        var deletedTarget: AdminCategoryResponseCategory? = null
        render(
            state(deleteTarget = null),
            onRequestDelete = { requested++; deletedTarget = it },
            onDismissDelete = { dismissed++ },
        )
        composeRule.onAllNodesWithText("Excluir")[0].performScrollTo().performClick()
        assertEquals(1, requested)
        assertEquals(1, deletedTarget?.id)
        val expectedBody = copy(R.string.admin_dialog_delete_body, "Temperatura Câmara")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNodeWithText("Cancelar").performClick()
        assertEquals(1, dismissed)
    }

    @Test fun `confirmed delete from list item invokes request once and confirm once`() {
        var requestCount = 0
        var confirmCount = 0
        var requestedCategory: AdminCategoryResponseCategory? = null
        render(
            state(deleteTarget = null),
            onRequestDelete = {
                requestCount++
                requestedCategory = it
            },
            onConfirmDelete = { confirmCount++ },
        )

        composeRule.onAllNodesWithText("Excluir")[0].performScrollTo().performClick()
        assertEquals(1, requestCount)
        assertEquals(1, requestedCategory?.id)

        val expectedBody = copy(R.string.admin_dialog_delete_body, "Temperatura Câmara")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()
        composeRule.onNode(hasAnyAncestor(isDialog()) and hasText(copy(R.string.admin_action_delete)) and hasClickAction()).performClick()

        assertEquals(1, requestCount)
        assertEquals(1, confirmCount)
    }

    @Test fun `loading error refusal and saving states are rendered`() {
        render(state(
            loading = true,
            saving = true,
            categories = emptyList(),
            error = CategoriesViewModel.REFUSED,
            refusedStatus = 400,
            editingId = 1,
        ))

        composeRule.onNodeWithText("Carregando", substring = true).assertIsDisplayed()
        val expectedRefused = copy(R.string.categories_error_refused)
        composeRule.onNodeWithText(expectedRefused).assertIsDisplayed()
        composeRule.onNodeWithText("Status: 400").assertDoesNotExist()
        composeRule.onNodeWithText("Aceitar").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test fun `empty list renders empty notice`() {
        render(state(loading = false, categories = emptyList()))
        composeRule.onNodeWithText("Nenhuma categoria").assertIsDisplayed()
    }

    @Test fun `back callback is wired and refresh button is removed`() {
        var backs = 0
        render(state(), onBack = { backs++ })

        composeRule.onNodeWithText("Voltar").performClick()
        assertEquals(1, backs)
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test
    fun `critical administration action controls meet 48dp touch target bounds`() {
        render(state(editingId = 1, deleteTarget = category(1, "Temperatura Câmara")))

        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()

        val cancelNodes = composeRule.onAllNodesWithText("Cancelar")
        cancelNodes.assertCountEquals(2)

        val formCancelBounds = cancelNodes[0].getUnclippedBoundsInRoot()
        assertTrue(
            "Form Cancelar height must be >= 48dp but was ${formCancelBounds.bottom - formCancelBounds.top}",
            formCancelBounds.bottom - formCancelBounds.top >= 48.dp,
        )
        assertTrue(
            "Form Cancelar width must be >= 48dp but was ${formCancelBounds.right - formCancelBounds.left}",
            formCancelBounds.right - formCancelBounds.left >= 48.dp,
        )

        val dialogCancelBounds = cancelNodes[1].getUnclippedBoundsInRoot()
        assertTrue(
            "Dialog Cancelar height must be >= 48dp but was ${dialogCancelBounds.bottom - dialogCancelBounds.top}",
            dialogCancelBounds.bottom - dialogCancelBounds.top >= 48.dp,
        )
        assertTrue(
            "Dialog Cancelar width must be >= 48dp but was ${dialogCancelBounds.right - dialogCancelBounds.left}",
            dialogCancelBounds.right - dialogCancelBounds.left >= 48.dp,
        )
    }

    @Test
    fun `save shows confirmation dialog and confirm invokes onSave`() {
        var saved = 0
        render(state(editingId = 1, namePt = "Nova Categoria"), onSave = { saved++ })

        // El botón vive en el pie fijo del modal, así que se alcanza sin desplazar la pantalla.
        composeRule.onNodeWithText("Aceitar").performClick()
        val expectedBody = copy(R.string.admin_dialog_save_body, "Nova Categoria")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, saved)
    }

    @Test
    fun `save confirmation cancel does not invoke onSave`() {
        var saved = 0
        render(state(editingId = 1, namePt = "Nova Categoria"), onSave = { saved++ })

        // El botón vive en el pie fijo del modal, así que se alcanza sin desplazar la pantalla.
        composeRule.onNodeWithText("Aceitar").performClick()
        val expectedBody = copy(R.string.admin_dialog_save_body, "Nova Categoria")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onAllNodesWithText("Cancelar")[1].performClick()
        assertEquals(0, saved)
    }

    @Test
    fun `toggle shows confirmation dialog and confirm invokes onToggle`() {
        var toggled = 0
        render(state(), onToggle = { toggled++ })

        composeRule.onAllNodesWithText("Desativar")[0].performScrollTo().performClick()
        val expectedBody = copy(R.string.admin_dialog_toggle_off_body, "Temperatura Câmara")
        composeRule.onNodeWithText(expectedBody).assertIsDisplayed()

        composeRule.onNodeWithText("Confirmar").performClick()
        assertEquals(1, toggled)
    }

    @Test
    fun `outcome shows result dialog and close invokes onDismissOutcome`() {
        var dismissed = 0
        render(
            state().copy(outcome = AdminOutcome(isSuccess = true, message = UiText.of(R.string.admin_categories_created))),
            onDismissOutcome = { dismissed++ },
        )

        val expectedSuccess = copy(R.string.admin_categories_created)
        composeRule.onNodeWithText(expectedSuccess).assertIsDisplayed()
        composeRule.onNodeWithText("Fechar").performClick()
        assertEquals(1, dismissed)
    }
}
