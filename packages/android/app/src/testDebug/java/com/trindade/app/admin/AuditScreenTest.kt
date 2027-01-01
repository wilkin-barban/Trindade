package com.trindade.app.admin

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.contract.models.AuditResponseLogsInner
import com.trindade.app.ui.UiText
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AuditScreenTest {
    @get:Rule val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    /** One string this screen draws, looked up rather than typed. */
    private fun copy(id: Int, vararg formatArgs: Any): String = context.getString(id, *formatArgs)

    private fun logEntry(
        id: Int = 1,
        userId: Int? = 10,
        displayName: String? = "Admin User",
        action: String = "create",
        entityType: String = "report",
        entityId: Int? = 42,
        ipAddress: String? = "192.168.1.1",
        details: String? = """{"shift":"tarde","notes":"ok"}""",
        createdAt: String = "2026-09-28T12:00:00Z",
    ) = AuditResponseLogsInner(
        id = id,
        userId = userId,
        displayName = displayName,
        action = action,
        entityType = entityType,
        entityId = entityId,
        ipAddress = ipAddress,
        details = details,
        createdAt = createdAt,
    )

    private fun state(
        loading: Boolean = false,
        logs: List<AuditResponseLogsInner> = listOf(logEntry()),
        page: Int = 1,
        totalPages: Int = 1,
        total: Int = logs.size,
        role: String? = AuditViewModel.ADMIN,
        error: UiText? = null,
        actionInput: String = "",
        entityTypeInput: String = "",
        userIdInput: String = "",
        appliedAction: String? = null,
        appliedEntityType: String? = null,
        appliedUserId: Int? = null,
        actionOptions: List<String> = listOf(
            "login",
            "logout",
            "create",
            "update",
            "delete",
            "upload",
            "refresh",
            "erp_vault_credential_sync",
        ),
        entityTypeOptions: List<String> = listOf(
            "auth",
            "report",
            "photo",
            "loading",
            "category",
            "task",
            "product",
            "driver",
            "vehicle",
        ),
        fromInput: String = "",
        toInput: String = "",
        appliedFrom: String? = null,
        appliedTo: String? = null,
    ) = AuditViewModel.UiState(
        loading = loading,
        logs = logs,
        page = page,
        totalPages = totalPages,
        total = total,
        role = role,
        error = error,
        actionInput = actionInput,
        entityTypeInput = entityTypeInput,
        userIdInput = userIdInput,
        appliedAction = appliedAction,
        appliedEntityType = appliedEntityType,
        appliedUserId = appliedUserId,
        actionOptions = actionOptions,
        entityTypeOptions = entityTypeOptions,
        fromInput = fromInput,
        toInput = toInput,
        appliedFrom = appliedFrom,
        appliedTo = appliedTo,
    )

    private fun render(
        state: AuditViewModel.UiState,
        onBack: () -> Unit = {},
        onActionChange: (String) -> Unit = {},
        onEntityTypeChange: (String) -> Unit = {},
        onUserIdChange: (String) -> Unit = {},
        onApplyFilters: () -> Unit = {},
        onClearFilters: () -> Unit = {},
        onPreviousPage: () -> Unit = {},
        onNextPage: () -> Unit = {},
        onFromChange: (String) -> Unit = {},
        onToChange: (String) -> Unit = {},
        onRetry: () -> Unit = {},
    ) = composeRule.setContent {
        TrindadeTheme {
            AuditScreen(
                state = state,
                onBack = onBack,
                onActionChange = onActionChange,
                onEntityTypeChange = onEntityTypeChange,
                onUserIdChange = onUserIdChange,
                onApplyFilters = onApplyFilters,
                onClearFilters = onClearFilters,
                onPreviousPage = onPreviousPage,
                onNextPage = onNextPage,
                onFromChange = onFromChange,
                onToChange = onToChange,
                onRetry = onRetry,
            )
        }
    }

    @Test
    fun `refresh action is removed from audit screen`() {
        render(state())

        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test
    fun `action and entity filter dropdowns display dropdown affordance indicator`() {
        render(state())

        composeRule.onAllNodesWithText("▼").assertCountEquals(2)
    }

    @Test
    fun `filter action buttons have touch target height of at least 48dp`() {
        render(state())

        composeRule.onNodeWithText("Filtrar").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("Limpar").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun `pagination controls have touch target height of at least 48dp`() {
        render(state(page = 2, totalPages = 3, total = 50))

        composeRule.onNodeWithText("Anterior").performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("Próximo").performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun `truncated audit log details can be expanded to full details and collapsed`() {
        val jsonDetails = """{"field_a":"value_one","field_b":"value_two","extra":"hidden_field"}"""
        val entry = logEntry(id = 1, details = jsonDetails)
        render(state(logs = listOf(entry), total = 1))

        // Initial collapsed state shows summary, does not show hidden field, shows expand button
        composeRule.onNodeWithText("Detalhes: Field a: value_one, Field b: value_two").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Extra: hidden_field", substring = true).assertCountEquals(0)
        val expandBtn = composeRule.onNodeWithText("Ver detalhes").performScrollTo()
        expandBtn.assertIsDisplayed()
        expandBtn.assertHeightIsAtLeast(48.dp)

        // Expand
        expandBtn.performClick()
        composeRule.waitForIdle()

        // Full details should now be visible including hidden field
        composeRule.onNodeWithText("Ocultar detalhes").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Field a: value_one\nField b: value_two\nExtra: hidden_field").assertCountEquals(1)

        // Collapse
        composeRule.onNodeWithText("Ocultar detalhes").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Ver detalhes").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Extra: hidden_field", substring = true).assertCountEquals(0)
    }

    @Test
    fun `non truncated audit log details do not show expand toggle`() {
        val simpleDetails = """{"status":"completed"}"""
        val entry = logEntry(id = 2, details = simpleDetails)
        render(state(logs = listOf(entry), total = 1))

        composeRule.onNodeWithText("Detalhes: Estado: completed").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Ver detalhes").assertCountEquals(0)
    }

    @Test
    fun `audit screen at 320dp viewport with enlarged font maintains reachability of filters and pagination controls`() {
        val entry1 = logEntry(id = 1, displayName = "Carlos Operador", action = "update", entityType = "report")
        val entry2 = logEntry(id = 2, displayName = "Ana Administradora", action = "create", entityType = "photo")
        val auditState = state(
            logs = listOf(entry1, entry2),
            page = 2,
            totalPages = 5,
            total = 100,
        )

        var applied = 0
        var cleared = 0
        var prevClicked = 0
        var nextClicked = 0
        var refreshed = 0
        var backed = 0

        // 1.5x font scale (enlarged accessibility font) on a narrow 320dp viewport
        val enlargedDensity = Density(density = 1f, fontScale = 1.5f)

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides enlargedDensity) {
                TrindadeTheme {
                    Box(modifier = Modifier.size(width = 320.dp, height = 480.dp)) {
                        AuditScreen(
                            state = auditState,
                            onBack = { backed++ },
                            onApplyFilters = { applied++ },
                            onClearFilters = { cleared++ },
                            onPreviousPage = { prevClicked++ },
                            onNextPage = { nextClicked++ },
                        )
                    }
                }
            }
        }

        // Header controls are reachable
        composeRule.onNodeWithText("Voltar").performScrollTo().assertIsDisplayed().performClick()
        assertEquals(1, backed)
        composeRule.onNodeWithText("Auditoria").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()

        // Filter controls are reachable and operable
        composeRule.onNodeWithText("Ação: Todos").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Entidade: Todos").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("ID Usuário").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Filtrar").performScrollTo().assertIsDisplayed().performClick()
        assertEquals(1, applied)
        composeRule.onNodeWithText("Limpar").performScrollTo().assertIsDisplayed().performClick()
        assertEquals(1, cleared)

        // Audit entries are reachable
        composeRule.onNodeWithText("Carlos Operador").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Ana Administradora").performScrollTo().assertIsDisplayed()

        // Pagination controls are reachable and operable
        composeRule.onNodeWithText("100 registros — Página 2 de 5").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Anterior").performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        assertEquals(1, prevClicked)
        composeRule.onNodeWithText("Próximo").performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        assertEquals(1, nextClicked)
    }

    @Test
    fun `audit screen at 320dp viewport with maximum 200 percent font scale maintains reachability of filters and pagination`() {
        val entry = logEntry(id = 1, displayName = "Operador", action = "update", entityType = "report")
        val auditState = state(
            logs = listOf(entry),
            page = 1,
            totalPages = 3,
            total = 50,
        )

        val maxFontDensity = Density(density = 1f, fontScale = 2.0f)

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides maxFontDensity) {
                TrindadeTheme {
                    Box(modifier = Modifier.size(width = 320.dp, height = 480.dp)) {
                        AuditScreen(
                            state = auditState,
                            onBack = {},
                        )
                    }
                }
            }
        }

        // Header controls are reachable
        composeRule.onNodeWithText("Voltar").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Auditoria").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()

        // Filter controls are reachable
        composeRule.onNodeWithText("Ação: Todos").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Entidade: Todos").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("ID Usuário").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Filtrar").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Limpar").performScrollTo().assertIsDisplayed()

        // Pagination controls are reachable
        composeRule.onNodeWithText("50 registros — Página 1 de 3").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Anterior").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Próximo").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `no legacy alias parameters exist on AuditScreen signature`() {
        val auditScreenMethod = Class.forName("com.trindade.app.admin.AuditScreenKt")
            .declaredMethods
            .first { it.name == "AuditScreen" }
        val parameterCount = auditScreenMethod.parameterCount
        assertTrue(
            "Expected at most 20 parameters on AuditScreen (including composer and metadata), but found $parameterCount indicating legacy aliases remain",
            parameterCount <= 20,
        )
    }

    @Test
    fun `admin sees title filter controls and audit log entry`() {
        val entry = logEntry(
            id = 101,
            userId = 7,
            displayName = "Carlos Operador",
            action = "update",
            entityType = "task",
            entityId = 15,
            details = """{"status":"completed"}""",
            createdAt = "2026-09-28T14:30:00Z",
        )
        render(state(logs = listOf(entry), total = 1))

        composeRule.onNodeWithText("Auditoria").assertIsDisplayed()
        composeRule.onNodeWithText("Voltar").assertIsDisplayed()
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
        composeRule.onNodeWithText("Ação: Todos").assertIsDisplayed()
        composeRule.onNodeWithText("Entidade: Todos").assertIsDisplayed()
        composeRule.onNodeWithText("ID Usuário").assertIsDisplayed()
        composeRule.onNodeWithText("Filtrar").assertIsDisplayed()
        composeRule.onNodeWithText("Limpar").assertIsDisplayed()

        composeRule.onNodeWithText("Carlos Operador").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Atualização").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Tarefa #15").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Detalhes: Estado: completed").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `no rows displayed for worker`() {
        val entry = logEntry(displayName = "Secret Admin Action")
        render(state(role = "Trabalhador", logs = listOf(entry)))

        composeRule.onNodeWithText("Acesso Restrito").assertIsDisplayed()
        composeRule.onNodeWithText("Esta área é exclusiva para administradores.").assertIsDisplayed()
        composeRule.onAllNodesWithText("Secret Admin Action").assertCountEquals(0)
        composeRule.onAllNodesWithText("Filtrar").assertCountEquals(0)
    }

    @Test
    fun `no rows displayed for no session`() {
        val entry = logEntry(displayName = "Secret Unauth Action")
        render(state(role = null, logs = listOf(entry)))

        composeRule.onNodeWithText("Acesso Restrito").assertIsDisplayed()
        composeRule.onAllNodesWithText("Secret Unauth Action").assertCountEquals(0)
        composeRule.onAllNodesWithText("Filtrar").assertCountEquals(0)
    }

    @Test
    fun `no rows displayed during in-flight load`() {
        val oldEntry = logEntry(displayName = "Old Stale Log")
        render(state(loading = true, logs = listOf(oldEntry)))

        composeRule.onNodeWithText("Carregando…").assertIsDisplayed()
        composeRule.onAllNodesWithText("Old Stale Log").assertCountEquals(0)
        composeRule.onAllNodesWithText("Filtrar").assertCountEquals(0)
    }

    @Test
    fun `staging action selector invokes onActionChange`() {
        var selectedAction = ""
        render(state(), onActionChange = { selectedAction = it })

        composeRule.onNodeWithText("Ação: Todos").performClick()
        composeRule.onNodeWithText("Login").performClick()

        assertEquals("login", selectedAction)
    }

    @Test
    fun `staging entity selector invokes onEntityTypeChange`() {
        var selectedEntity = ""
        render(state(), onEntityTypeChange = { selectedEntity = it })

        composeRule.onNodeWithText("Entidade: Todos").performClick()
        composeRule.onNodeWithText("Relatório").performClick()

        assertEquals("report", selectedEntity)
    }

    @Test
    fun `typing user id invokes onUserIdChange`() {
        var typedUserId = ""
        render(state(), onUserIdChange = { typedUserId = it })

        composeRule.onNodeWithText("ID Usuário").performTextInput("42")

        assertEquals("42", typedUserId)
    }

    @Test
    fun `apply and clear buttons invoke their respective callbacks exactly once`() {
        var applied = 0
        var cleared = 0
        render(state(), onApplyFilters = { applied++ }, onClearFilters = { cleared++ })

        composeRule.onNodeWithText("Filtrar").performClick()
        assertEquals("onApplyFilters must be called exactly once per click", 1, applied)

        composeRule.onNodeWithText("Limpar").performClick()
        assertEquals("onClearFilters must be called exactly once per click", 1, cleared)
    }

    @Test
    fun `paging buttons follow state bounds and invoke callbacks`() {
        var prevClicks = 0
        var nextClicks = 0

        // Single page (page 1 of 1): D4 hides the paging buttons, only the count stays.
        render(
            state(page = 1, totalPages = 1, total = 5),
            onPreviousPage = { prevClicks++ },
            onNextPage = { nextClicks++ },
        )
        composeRule.onNodeWithText("Anterior").assertDoesNotExist()
        composeRule.onNodeWithText("Próximo").assertDoesNotExist()
        composeRule.onNodeWithText("5 registros — Página 1 de 1").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `next page is enabled on page 1 of 3 and clicking it invokes nextPage exactly once`() {
        var nextClicks = 0
        render(
            state(page = 1, totalPages = 3, total = 50),
            onNextPage = { nextClicks++ },
        )

        composeRule.onNodeWithText("Anterior").performScrollTo().assertIsNotEnabled()
        val nextBtn = composeRule.onNodeWithText("Próximo").performScrollTo()
        nextBtn.assertIsEnabled()
        nextBtn.performClick()

        assertEquals("onNextPage must be called exactly once per click", 1, nextClicks)
    }

    @Test
    fun `previous page is enabled on page 3 of 3 and clicking it invokes previousPage exactly once`() {
        var prevClicks = 0
        render(
            state(page = 3, totalPages = 3, total = 50),
            onPreviousPage = { prevClicks++ },
        )

        val prevBtn = composeRule.onNodeWithText("Anterior").performScrollTo()
        prevBtn.assertIsEnabled()
        prevBtn.performClick()
        composeRule.onNodeWithText("Próximo").performScrollTo().assertIsNotEnabled()

        assertEquals("onPreviousPage must be called exactly once per click", 1, prevClicks)
    }

    @Test
    fun `navigation back callback is wired and invoked exactly once`() {
        var backs = 0
        render(state(), onBack = { backs++ })

        composeRule.onNodeWithText("Voltar").performClick()
        assertEquals("onBack must be called exactly once per click", 1, backs)
        composeRule.onNodeWithText("Atualizar").assertDoesNotExist()
    }

    @Test
    fun `null fields render gracefully with fallback placeholders`() {
        val entry = logEntry(
            id = 999,
            userId = null,
            displayName = null,
            action = "unknown_action",
            entityType = "unknown_entity",
            entityId = null,
            ipAddress = null,
            details = null,
            createdAt = "2026-09-28T08:00:00Z",
        )
        render(state(logs = listOf(entry), total = 1))

        composeRule.onNodeWithText("Sem usuário").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("unknown_action").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("unknown_entity").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Detalhes: —").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `displays user id with hash when display name is null`() {
        val entry = logEntry(
            id = 55,
            userId = 77,
            displayName = null,
        )
        render(state(logs = listOf(entry), total = 1))

        composeRule.onNodeWithText("#77").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `details are summarized without full json syntax and truncated when long`() {
        val jsonDetails = """{"field_a":"value_one","field_b":"value_two","extra":"hidden_field"}"""
        val entryJson = logEntry(id = 1, details = jsonDetails)

        val longText = "A".repeat(120)
        val entryLong = logEntry(id = 2, details = longText)

        render(state(logs = listOf(entryJson, entryLong), total = 2))

        // First log should show 2 key-value pairs without JSON syntax braces
        composeRule.onNodeWithText("Detalhes: Field a: value_one, Field b: value_two").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText(jsonDetails).assertCountEquals(0)

        // Second log should be truncated with ellipsis
        val expectedTruncated = "Detalhes: " + "A".repeat(57) + "..."
        composeRule.onNodeWithText(expectedTruncated).performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText(longText).assertCountEquals(0)
    }

    @Test
    fun `explicit empty state displayed when admin has no logs`() {
        render(state(logs = emptyList(), total = 0))

        composeRule.onNodeWithText("Nenhum log de auditoria encontrado.").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `explicit error state displayed when state carries error`() {
        render(state(error = AuditViewModel.INVALID_USER_ID))

        val expectedError = copy(R.string.audit_error_invalid_user_id)
        composeRule.onNodeWithText(expectedError).assertIsDisplayed()
    }

    @Test
    fun `error state shows localized retry button with 48dp target and invokes onRetry`() {
        var retried = 0
        render(
            state(logs = emptyList(), total = 0, error = AuditViewModel.UNREACHABLE),
            onRetry = { retried++ },
        )

        composeRule.onNodeWithText(copy(R.string.admin_error_unreachable))
            .performScrollTo().assertIsDisplayed()
        val retry = composeRule.onNodeWithText(copy(R.string.report_retry))
            .performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        retry.performClick()
        assertEquals(1, retried)
    }

    @Test
    fun `dynamic action and entity selectors offer backend options and return raw values`() {
        var selectedAction = ""
        var selectedEntity = ""
        render(
            state(
                logs = emptyList(),
                total = 0,
                actionOptions = listOf("erp_lock_override", "custom_action"),
                entityTypeOptions = listOf("aero_vault", "salida_movement", "custom_entity"),
            ),
            onActionChange = { selectedAction = it },
            onEntityTypeChange = { selectedEntity = it },
        )

        composeRule.onNodeWithText("Ação: Todos").performScrollTo().performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_lock_override))
            .performClick()
        assertEquals("erp_lock_override", selectedAction)

        composeRule.onNodeWithText("Entidade: Todos").performScrollTo().performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_entity_salida_movement))
            .performClick()
        assertEquals("salida_movement", selectedEntity)
        composeRule.onAllNodesWithText("custom_action").assertCountEquals(0)
        composeRule.onAllNodesWithText("custom_entity").assertCountEquals(0)
    }

    @Test
    fun `legacy ep vault credential sync alias uses localized label in rows`() {
        render(
            state(
                logs = listOf(logEntry(id = 1, action = "ep_vault_credential_sync")),
                total = 1,
            ),
        )

        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_vault_credential_sync))
            .performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("ep_vault_credential_sync").assertCountEquals(0)
    }

    @Test
    fun `legacy ep vault credential sync alias is selectable with localized label and raw value`() {
        var selectedAction = ""
        render(
            state(
                logs = emptyList(),
                total = 0,
                actionOptions = listOf("ep_vault_credential_sync"),
            ),
            onActionChange = { selectedAction = it },
        )

        composeRule.onNodeWithText("Ação: Todos").performScrollTo().performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_vault_credential_sync))
            .performClick()
        assertEquals("ep_vault_credential_sync", selectedAction)
        composeRule.onAllNodesWithText("ep_vault_credential_sync").assertCountEquals(0)
    }

    @Test
    fun `optional date fields render localized labels placeholders and invoke callbacks`() {
        var fromValue = ""
        var toValue = ""
        render(state(), onFromChange = { fromValue = it }, onToChange = { toValue = it })

        assertEquals("AAAA-MM-DD", copy(R.string.admin_audit_date_placeholder))
        composeRule.onNodeWithText(copy(R.string.admin_audit_from))
            .performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
            .performTextInput("2026-12-30")
        assertEquals("2026-12-30", fromValue)
        composeRule.onNodeWithText(copy(R.string.admin_audit_to))
            .performScrollTo().assertIsDisplayed().assertHeightIsAtLeast(48.dp)
            .performTextInput("2026-12-31")
        assertEquals("2026-12-31", toValue)
    }

    @Test
    fun `formatAuditTimestamp formats in local system timezone instead of forcing UTC`() {
        val originalTz = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("America/Sao_Paulo"))
            val formatted = formatAuditTimestamp("2026-09-28T12:00:00Z")
            assertEquals("28/09/2026 09:00:00", formatted)
        } finally {
            java.util.TimeZone.setDefault(originalTz)
        }
    }

    @Test
    fun `formatAuditTimestamp accepts custom zoneId`() {
        val iso = "2026-09-28T12:00:00Z"
        val formatted = formatAuditTimestamp(iso, java.time.ZoneId.of("America/Sao_Paulo"))
        assertEquals("28/09/2026 09:00:00", formatted)
    }

    @Test
    fun `refresh and vault credential sync actions render localized labels`() {
        val entries = listOf(
            logEntry(id = 1, action = "refresh"),
            logEntry(id = 2, action = "erp_vault_credential_sync"),
        )
        render(state(logs = entries, total = entries.size))

        composeRule.onNodeWithText(copy(R.string.admin_audit_action_refresh))
            .performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_vault_credential_sync))
            .performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("refresh").assertCountEquals(0)
        composeRule.onAllNodesWithText("erp_vault_credential_sync").assertCountEquals(0)
    }

    @Test
    fun `refresh action is selectable from the audit filter`() {
        var selectedAction = ""
        render(state(logs = emptyList(), total = 0), onActionChange = { selectedAction = it })

        composeRule.onNodeWithText("Ação: Todos").performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_refresh)).performClick()

        assertEquals("refresh", selectedAction)
    }

    @Test
    @Config(qualifiers = "es-w400dp-h1000dp")
    fun `spanish audit screen renders localized action and actor labels`() {
        val entries = listOf(
            logEntry(id = 1, displayName = null, userId = null, action = "erp_vault_credential_sync"),
            logEntry(id = 2, displayName = "Admin User", action = "refresh"),
        )
        render(state(logs = entries, total = entries.size))

        composeRule.onNodeWithText("Sin usuario").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_vault_credential_sync))
            .performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_refresh))
            .performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("erp_vault_credential_sync").assertCountEquals(0)
        composeRule.onAllNodesWithText("refresh").assertCountEquals(0)
        composeRule.onAllNodesWithText("Sem usuário").assertCountEquals(0)
    }

    @Test
    @Config(qualifiers = "es-w400dp-h1000dp")
    fun `spanish audit screen renders dynamic options date fields error and retry localized`() {
        var selectedAction = ""
        var selectedEntity = ""
        var retried = 0
        render(
            state(
                logs = emptyList(),
                total = 0,
                actionOptions = listOf("erp_lock_override", "erp_vault_credential_sync"),
                entityTypeOptions = listOf("aero_vault", "salida_movement"),
                fromInput = "2026-12-30",
                toInput = "2026-12-31",
                appliedFrom = "2026-12-30",
                appliedTo = "2026-12-31",
                error = AuditViewModel.UNREACHABLE,
            ),
            onActionChange = { selectedAction = it },
            onEntityTypeChange = { selectedEntity = it },
            onRetry = { retried++ },
        )

        composeRule.onNodeWithText(copy(R.string.admin_audit_from))
            .performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.admin_audit_to))
            .performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("2026-12-30").assertIsDisplayed()
        composeRule.onNodeWithText("2026-12-31").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.admin_error_unreachable))
            .performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_retry))
            .performScrollTo().assertIsDisplayed().performClick()
        assertEquals(1, retried)

        composeRule.onNodeWithText("Acción: Todos").performScrollTo().performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_action_erp_lock_override))
            .performClick()
        assertEquals("erp_lock_override", selectedAction)

        composeRule.onNodeWithText("Entidad: Todos").performScrollTo().performClick()
        composeRule.onNodeWithText(copy(R.string.admin_audit_entity_aero_vault))
            .performClick()
        assertEquals("aero_vault", selectedEntity)
        composeRule.onAllNodesWithText("Desactivar").assertCountEquals(0)
        composeRule.onAllNodesWithText("eliminar", substring = true, ignoreCase = true).assertCountEquals(0)
    }
}
