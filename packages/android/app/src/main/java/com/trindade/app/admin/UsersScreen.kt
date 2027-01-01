package com.trindade.app.admin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.trindade.app.R
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.ui.components.AdminSearchField
import com.trindade.app.ui.components.matchesSearchQuery
import com.trindade.app.ui.components.AdminConfirmDialog
import com.trindade.app.ui.components.AdminConfirmation
import com.trindade.app.ui.components.AdminDestructiveButton
import com.trindade.app.ui.components.AdminDestructiveConfirmButton
import com.trindade.app.ui.components.AdminPrimaryButton
import com.trindade.app.ui.components.AdminResultDialog
import com.trindade.app.ui.components.AdminSecondaryButton
import com.trindade.app.ui.components.NavigationActionButton
import com.trindade.app.ui.resolve
import com.trindade.app.ui.components.AppAlertDialog

/**
 * Renders the user management administration UI driven strictly by [UsersViewModel.UiState].
 *
 * All state mutations are surfaced via direct callbacks following the `on*` convention without
 * aliases or direct deletion bypass.
 */
@Composable
fun UsersScreen(
    state: UsersViewModel.UiState,
        onBack: () -> Unit,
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
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var showForm by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var localDeleteTarget by remember { mutableStateOf<AdminUserResponseUser?>(null) }
    var localDefinitiveTarget by remember { mutableStateOf<AdminUserResponseUser?>(null) }
    var pendingConfirmation by remember { mutableStateOf<AdminConfirmation?>(null) }

    Box(modifier = modifier.fillMaxSize()) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            NavigationActionButton(onClick = onBack) { Text(stringResource(R.string.admin_back)) }
            Text(stringResource(R.string.admin_section_users), style = MaterialTheme.typography.titleLarge)
        }

        if (state.loading) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator()
                Text(stringResource(R.string.admin_loading))
            }
        }

        state.error?.let { error ->
            // USER_HAS_HISTORY compone sus conteos con plurals: «1 relatório», no «1 relatórios».
            val text = if (error.resId == R.string.users_error_has_history && error.args.size == 4) {
                stringResource(
                    R.string.users_error_has_history,
                    pluralStringResource(R.plurals.users_history_reports, (error.args[0] as Number).toInt(), (error.args[0] as Number).toInt()),
                    pluralStringResource(R.plurals.users_history_launches, (error.args[1] as Number).toInt(), (error.args[1] as Number).toInt()),
                    pluralStringResource(R.plurals.users_history_salida_movements, (error.args[2] as Number).toInt(), (error.args[2] as Number).toInt()),
                    (error.args[3] as Number).toInt(),
                )
            } else {
                error.resolve()
            }
            Text(text, color = MaterialTheme.colorScheme.error)
        }

        if (state.isAdmin) {
            AdminPrimaryButton(
                onClick = { showForm = true },
                enabled = !state.saving,
                text = stringResource(R.string.admin_new_user),
            )
        }


        AdminSearchField(query = searchQuery, onQueryChange = { searchQuery = it })
        val visibleUsers = state.users.filter { user ->
            matchesSearchQuery(searchQuery, user.username, user.displayName, user.roleName)
        }
        visibleUsers.forEach { user ->
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(user.username, style = MaterialTheme.typography.titleMedium)
                    if (user.displayName.isNotBlank()) {
                        Text(user.displayName)
                    }
                    val roleText = when (user.roleId) {
                        1 -> stringResource(R.string.admin_role_admin)
                        2 -> stringResource(R.string.admin_role_worker)
                        else -> user.roleName.ifBlank { stringResource(R.string.admin_role_unknown, user.roleId) }
                    }
                    Text(roleText)
                    Text(if (user.isActive == 1) stringResource(R.string.admin_status_active) else stringResource(R.string.admin_status_inactive))
                    Text(
                        text = stringResource(
                            if (user.erpCredentialConfigured) R.string.admin_users_erp_configured
                            else R.string.admin_users_erp_not_configured,
                        ),
                        style = MaterialTheme.typography.labelMedium,
                    )
                    if (user.mustChangePassword) {
                        Text(
                            text = stringResource(R.string.admin_users_must_change_badge),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }

                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (state.canEdit(user)) {
                            AdminSecondaryButton(onClick = { onEdit(user) }, text = stringResource(R.string.admin_action_edit))
                        } else {
                            Text(stringResource(R.string.admin_read_only), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (state.canToggle(user)) {
                            AdminSecondaryButton(
                                onClick = {
                                    val isActivating = user.isActive != 1
                                    val titleRes = if (isActivating) R.string.admin_action_activate else R.string.admin_action_deactivate
                                    val bodyRes = if (isActivating) R.string.admin_dialog_toggle_on_body else R.string.admin_dialog_toggle_off_body
                                    val name = user.username.ifBlank { user.displayName }
                                    pendingConfirmation = AdminConfirmation(
                                        title = context.getString(titleRes),
                                        message = context.getString(bodyRes, name),
                                        confirmLabel = context.getString(R.string.admin_action_confirm),
                                        onConfirm = {
                                            pendingConfirmation = null
                                            onToggle(user)
                                        },
                                    )
                                },
                                text = if (user.isActive == 1) stringResource(R.string.admin_action_deactivate) else stringResource(R.string.admin_action_activate),
                            )
                        }
                        if (state.canResetPassword(user)) {
                            AdminSecondaryButton(
                                onClick = { onRequestResetPassword(user) },
                                text = stringResource(R.string.admin_users_reset_password),
                            )
                        }
                        // Inactivo con historia: la salida es la exclusión definitiva, con su
                        // propio botón habilitado y su propio diálogo. Activo con historia: el
                        // botón queda deshabilitado y con el motivo debajo, como el «Libera após
                        // verificar no ERP» de Salida/Massas.
                        if (state.canDeleteDefinitive(user)) {
                            AdminDestructiveButton(
                                onClick = {
                                    onRequestDefinitiveDelete(user)
                                    localDefinitiveTarget = user
                                },
                                enabled = !state.saving,
                                text = stringResource(R.string.users_definitive_delete_action),
                            )
                        }
                        // Con historia el botón no desaparece: queda deshabilitado y con el
                        // motivo debajo, como el «Libera após verificar no ERP» de Salida/Massas.
                        // Desaparecerlo dejaba al operador sin saber que la acción existe ni por
                        // qué no puede usarla con esta fila.
                        val deleteBlockedByHistory =
                            state.isAdmin && user.id != state.currentUserId && user.hasHistory && !state.canDeleteDefinitive(user)
                        if (state.canDelete(user) || deleteBlockedByHistory) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                AdminDestructiveButton(
                                    onClick = {
                                        onRequestDelete(user)
                                        localDeleteTarget = user
                                    },
                                    enabled = !state.saving && !deleteBlockedByHistory,
                                    text = stringResource(R.string.admin_action_delete),
                                )
                                if (deleteBlockedByHistory) {
                                    Text(
                                        text = stringResource(
                                            if (user.isActive == 1) {
                                                R.string.users_delete_blocked_history_active
                                            } else {
                                                R.string.users_delete_blocked_history
                                            },
                                        ),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (!state.loading && state.users.isEmpty()) {
            Text(stringResource(R.string.admin_no_users))
        }
        if (!state.loading && state.users.isNotEmpty() && visibleUsers.isEmpty()) {
            Text(stringResource(R.string.admin_search_no_results, searchQuery.trim()))
        }
    }

    }
    val targetToDelete = (state.deleteTarget ?: localDeleteTarget)?.takeIf { state.canDelete(it) }
    val deleteConfirmation = targetToDelete?.let { user ->
        val name = user.username.ifBlank { user.displayName }
        AdminConfirmation(
            title = stringResource(R.string.users_delete_confirm_title),
            message = stringResource(R.string.users_delete_confirm_body, name),
            confirmLabel = stringResource(R.string.admin_action_delete),
            isDestructive = true,
            onConfirm = {
                localDeleteTarget = null
                onConfirmDelete()
            },
        )
    }

    // El alta y la edición de una cuenta, en el modal compartido y fuera del Column que scrollea.
    if (state.isAdmin && (showForm || state.editingId != null)) {
        val isCreate = state.editingId == null
        AdminFormDialog(
            title = stringResource(if (isCreate) R.string.admin_new_user else R.string.admin_action_edit),
            onDismiss = {
                showForm = false
                onCancel()
            },
            onSubmit = {
                val titleRes = if (isCreate) R.string.admin_action_create else R.string.admin_action_save
                val bodyRes = if (isCreate) R.string.admin_dialog_create_body else R.string.admin_dialog_save_body
                val userName = state.username.ifBlank { state.displayName }
                pendingConfirmation = AdminConfirmation(
                    title = context.getString(titleRes),
                    message = context.getString(bodyRes, userName),
                    confirmLabel = context.getString(R.string.admin_action_confirm),
                    onConfirm = {
                        pendingConfirmation = null
                        onSave()
                    },
                )
            },
            saving = state.saving,
            submitEnabled = !state.saving && !state.loading && if (state.isSelfEditing) {
                state.displayName.trim().isNotEmpty()
            } else {
                state.username.trim().isNotEmpty() && state.displayName.trim().isNotEmpty()
            },
            submitLabel = stringResource(R.string.admin_action_accept),
        ) {
            OutlinedTextField(
                value = state.username,
                onValueChange = onUsernameChange,
                label = { Text(stringResource(R.string.admin_field_username)) },
                enabled = !state.saving && !state.isSelfEditing,
                modifier = Modifier.fillMaxWidth(),
            )

            OutlinedTextField(
                value = state.displayName,
                onValueChange = onDisplayNameChange,
                label = { Text(stringResource(R.string.admin_field_display_name)) },
                enabled = !state.saving,
                modifier = Modifier.fillMaxWidth(),
            )

            if (isCreate) {
                Text(
                    text = stringResource(R.string.admin_users_temporary_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (!state.isSelfEditing) {
                Text(stringResource(R.string.admin_field_role), style = MaterialTheme.typography.labelLarge)
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    Row(
                        modifier = Modifier.selectable(
                            selected = state.roleId == 1,
                            enabled = !state.saving,
                            role = Role.RadioButton,
                            onClick = { onRoleIdChange(1) },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(
                            selected = state.roleId == 1,
                            onClick = null,
                            enabled = !state.saving,
                        )
                        Text(stringResource(R.string.admin_role_admin))
                    }
                    Row(
                        modifier = Modifier.selectable(
                            selected = state.roleId == 2,
                            enabled = !state.saving,
                            role = Role.RadioButton,
                            onClick = { onRoleIdChange(2) },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(
                            selected = state.roleId == 2,
                            onClick = null,
                            enabled = !state.saving,
                        )
                        Text(stringResource(R.string.admin_role_worker))
                    }
                }
            }

            if (state.editingId != null && !state.isSelfEditing) {
                Text(stringResource(R.string.admin_field_status), style = MaterialTheme.typography.labelLarge)
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    Row(
                        modifier = Modifier.selectable(
                            selected = state.isActive == 1,
                            enabled = !state.saving,
                            role = Role.RadioButton,
                            onClick = { onIsActiveChange(1) },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(
                            selected = state.isActive == 1,
                            onClick = null,
                            enabled = !state.saving,
                        )
                        Text(stringResource(R.string.admin_status_active))
                    }
                    Row(
                        modifier = Modifier.selectable(
                            selected = state.isActive == 0,
                            enabled = !state.saving,
                            role = Role.RadioButton,
                            onClick = { onIsActiveChange(0) },
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(
                            selected = state.isActive == 0,
                            onClick = null,
                            enabled = !state.saving,
                        )
                        Text(stringResource(R.string.admin_status_inactive))
                    }
                }
            }
        }
    }

    val targetDefinitive = (state.definitiveDeleteTarget ?: localDefinitiveTarget)?.takeIf { state.canDeleteDefinitive(it) }
    val definitiveConfirmation = targetDefinitive?.let { user ->
        val name = user.username.ifBlank { user.displayName }
        val counts = user.historyCounts
        AdminConfirmation(
            title = stringResource(R.string.users_definitive_delete_confirm_title),
            message = stringResource(
                R.string.users_definitive_delete_confirm_body,
                name,
                pluralStringResource(R.plurals.users_history_launches, counts.massaLaunches, counts.massaLaunches),
                pluralStringResource(R.plurals.users_history_reports, counts.reports, counts.reports),
                pluralStringResource(R.plurals.users_history_salida_movements, counts.salidaMovements, counts.salidaMovements),
            ),
            confirmLabel = stringResource(R.string.users_definitive_delete_action),
            isDestructive = true,
            onConfirm = {
                localDefinitiveTarget = null
                onConfirmDefinitiveDelete()
            },
        )
    }
    AdminConfirmDialog(
        confirmation = definitiveConfirmation,
        onDismiss = {
            localDefinitiveTarget = null
            onDismissDefinitiveDelete()
        },
    )

    AdminConfirmDialog(
        confirmation = deleteConfirmation ?: pendingConfirmation,
        onDismiss = {
            if (deleteConfirmation != null) {
                localDeleteTarget = null
                onDismissDelete()
            } else {
                pendingConfirmation = null
            }
        },
    )

    val resetConfirmation = state.resetTarget?.takeIf { state.canResetPassword(it) }?.let { user ->
        val name = user.username.ifBlank { user.displayName }
        AdminConfirmation(
            title = stringResource(R.string.admin_users_reset_confirm_title),
            message = stringResource(R.string.admin_users_reset_confirm_body, name),
            confirmLabel = stringResource(R.string.admin_users_reset_password),
            isDestructive = true,
            onConfirm = onConfirmResetPassword,
        )
    }
    AdminConfirmDialog(
        confirmation = resetConfirmation,
        onDismiss = onDismissResetPassword,
    )

    // La temporal, una sola vez: copiarla o anotarla acá, porque al cerrar se borra del estado.
    state.temporaryPassword?.let { notice ->
        val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
        var copied by remember(notice) { mutableStateOf(false) }
        AppAlertDialog(
            onDismissRequest = onDismissTemporaryPassword,
            title = { Text(stringResource(R.string.temporary_password_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        stringResource(
                            R.string.temporary_password_body,
                            notice.username,
                            notice.password,
                        ),
                    )
                    if (copied) {
                        Text(
                            text = stringResource(R.string.temporary_password_copied),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        clipboard.setText(
                            androidx.compose.ui.text.AnnotatedString(notice.password),
                        )
                        copied = true
                    },
                ) {
                    Text(stringResource(R.string.temporary_password_copy))
                }
            },
            dismissButton = {
                androidx.compose.material3.TextButton(onClick = onDismissTemporaryPassword) {
                    Text(stringResource(R.string.temporary_password_close))
                }
            },
        )
    }

    AdminResultDialog(
        outcome = state.outcome,
        onClose = onDismissOutcome,
    )
}

@Composable
fun UsersRoute(
    sessionKey: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: UsersViewModel = androidx.hilt.navigation.compose.hiltViewModel(key = sessionKey),
) {
    val state by viewModel.state.collectAsState()
    androidx.compose.runtime.LaunchedEffect(Unit) { viewModel.load() }
    androidx.activity.compose.BackHandler(enabled = true, onBack = onBack)
    UsersScreen(
        state = state,
        onBack = onBack,
        onUsernameChange = viewModel::onUsernameChange,
        onDisplayNameChange = viewModel::onDisplayNameChange,
        onRoleIdChange = viewModel::onRoleIdChange,
        onIsActiveChange = viewModel::onIsActiveChange,
        onSave = viewModel::save,
        onCancel = viewModel::cancelEdit,
        onEdit = viewModel::edit,
        onToggle = viewModel::toggle,
        onRequestDelete = viewModel::requestDelete,
        onConfirmDelete = viewModel::confirmDelete,
        onDismissDelete = viewModel::cancelDelete,
        onRequestDefinitiveDelete = viewModel::requestDefinitiveDelete,
        onConfirmDefinitiveDelete = viewModel::confirmDefinitiveDelete,
        onDismissDefinitiveDelete = viewModel::cancelDefinitiveDelete,
        onDismissOutcome = viewModel::dismissOutcome,
        onRequestResetPassword = viewModel::requestResetPassword,
        onConfirmResetPassword = viewModel::confirmResetPassword,
        onDismissResetPassword = viewModel::cancelResetPassword,
        onDismissTemporaryPassword = viewModel::dismissTemporaryPassword,
        modifier = modifier,
    )
}
