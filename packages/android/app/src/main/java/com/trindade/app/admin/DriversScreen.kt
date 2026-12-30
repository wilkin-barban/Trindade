package com.trindade.app.admin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.trindade.app.R
import com.trindade.app.contract.models.AdminDriverResponseDriver
import com.trindade.app.ui.BrazilianPhoneVisualTransformation
import com.trindade.app.ui.components.AdminChoiceChip
import com.trindade.app.ui.components.AdminDestructiveButton
import com.trindade.app.ui.components.AdminSearchField
import com.trindade.app.ui.components.matchesSearchQuery
import com.trindade.app.ui.components.AdminConfirmDialog
import com.trindade.app.ui.components.AdminConfirmation
import com.trindade.app.ui.components.AdminPrimaryButton
import com.trindade.app.ui.components.AdminResultDialog
import com.trindade.app.ui.components.AdminSecondaryButton
import com.trindade.app.ui.components.NavigationActionButton
import com.trindade.app.ui.filterPhoneDigits
import com.trindade.app.ui.resolve

/** Driver catalog UI. The ViewModel state supplies role and ownership policy. */
@Composable
fun DriversScreen(
    state: DriversViewModel.UiState,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onNameChange: (String) -> Unit,
    onPhoneChange: (String) -> Unit,
    onDriverTypeChange: (String) -> Unit,
    onSave: () -> Unit,
    onCancel: () -> Unit,
    onEdit: (AdminDriverResponseDriver) -> Unit,
    onToggle: (AdminDriverResponseDriver) -> Unit,
    onDelete: (AdminDriverResponseDriver) -> Unit = {},
    onDismissOutcome: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var showForm by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var wasSaving by remember { mutableStateOf(false) }
    var pendingConfirmation by remember { mutableStateOf<AdminConfirmation?>(null) }
    androidx.compose.runtime.LaunchedEffect(state.saving) {
        if (wasSaving && !state.saving && state.error == null) {
            showForm = false
        }
        wasSaving = state.saving
    }
    val canCreate = state.canCreate

    val casaLabel = stringResource(R.string.drivers_casa)
    val fleteroLabel = stringResource(R.string.drivers_fletero)

    Box(modifier = modifier.fillMaxSize()) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        ) {
            NavigationActionButton(onClick = onBack, text = stringResource(R.string.report_back))
            Text(stringResource(R.string.drivers_title), style = MaterialTheme.typography.titleLarge)
            NavigationActionButton(
                onClick = onRefresh,
                text = stringResource(R.string.drivers_update),
                enabled = !state.loading && !state.saving,
            )
        }
        if (state.loading) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator()
                Text(stringResource(R.string.admin_loading))
            }
        }
        state.error?.let { Text(it.resolve(), color = MaterialTheme.colorScheme.error) }

        if (canCreate) {
            AdminPrimaryButton(
                onClick = { showForm = true },
                enabled = !state.saving,
                text = stringResource(R.string.drivers_new_driver),
            )
        } else if (state.role != null && !state.loading) {
            Text(stringResource(R.string.drivers_read_only), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        AdminSearchField(query = searchQuery, onQueryChange = { searchQuery = it })
        val visibleDrivers = state.drivers.filter { driver ->
            matchesSearchQuery(searchQuery, driver.name, driver.phone)
        }
        visibleDrivers.forEach { driver ->
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(driver.name, style = MaterialTheme.typography.titleMedium)
                    // The number the fleet keeps, blank when nobody typed one: the list exists to show
                    // who can be reached on WhatsApp, and an empty line is that answer.
                    Text(driver.phone.orEmpty())
                    Text(if (driver.driverType == AdminDriverResponseDriver.DriverType.casa) stringResource(R.string.drivers_casa) else stringResource(R.string.drivers_fletero))
                    Text(if (driver.isActive == 1) stringResource(R.string.drivers_chip_active) else stringResource(R.string.drivers_chip_inactive))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    ) {
                        if (state.canEdit(driver)) {
                            AdminSecondaryButton(onClick = { onEdit(driver) }, text = stringResource(R.string.drivers_edit))
                        } else if (state.role != null) {
                            Text(stringResource(R.string.drivers_read_only), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (state.canToggle(driver)) {
                            AdminSecondaryButton(
                                onClick = {
                                    val isActivating = driver.isActive != 1
                                    val titleRes = if (isActivating) R.string.admin_action_activate else R.string.admin_action_deactivate
                                    val bodyRes = if (isActivating) R.string.admin_dialog_toggle_on_body else R.string.admin_dialog_toggle_off_body
                                    pendingConfirmation = AdminConfirmation(
                                        title = context.getString(titleRes),
                                        message = context.getString(bodyRes, driver.name),
                                        confirmLabel = context.getString(R.string.admin_action_confirm),
                                        onConfirm = {
                                            pendingConfirmation = null
                                            onToggle(driver)
                                        },
                                    )
                                },
                                text = if (driver.isActive == 1) stringResource(R.string.drivers_deactivate) else stringResource(R.string.drivers_activate),
                            )
                        }
                    }
                    // Excluir: con historia o (para el trabajador) con un motorista de la casa,
                    // el botón no desaparece: queda deshabilitado y con el motivo debajo, como
                    // en la exclusión de usuarios. Desaparecerlo dejaba al operador sin saber
                    // que la acción existe ni por qué no puede usarla con esta fila.
                    val deleteBlockedByHistory = driver.hasHistory
                    val deleteBlockedByCasa = !deleteBlockedByHistory && !state.isAdmin &&
                        driver.driverType == AdminDriverResponseDriver.DriverType.casa
                    if (state.role != null) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            AdminDestructiveButton(
                                onClick = {
                                    pendingConfirmation = AdminConfirmation(
                                        title = context.getString(R.string.admin_action_delete),
                                        message = context.getString(R.string.admin_dialog_delete_body, driver.name),
                                        confirmLabel = context.getString(R.string.admin_action_delete),
                                        isDestructive = true,
                                        onConfirm = {
                                            pendingConfirmation = null
                                            onDelete(driver)
                                        },
                                    )
                                },
                                enabled = !state.saving && state.canDelete(driver),
                                text = stringResource(R.string.admin_action_delete),
                            )
                            if (deleteBlockedByHistory) {
                                Text(
                                    text = stringResource(R.string.drivers_delete_blocked_history),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            } else if (deleteBlockedByCasa) {
                                Text(
                                    text = stringResource(R.string.drivers_delete_blocked_casa),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
        if (!state.loading && state.drivers.isEmpty()) Text(stringResource(R.string.admin_no_drivers))
        if (!state.loading && state.drivers.isNotEmpty() && visibleDrivers.isEmpty()) {
            Text(stringResource(R.string.admin_search_no_results, searchQuery.trim()))
        }
    }

    if (canCreate && (showForm || state.editingId != null)) {
        val isCreate = state.editingId == null
        AdminFormDialog(
            title = stringResource(if (isCreate) R.string.drivers_new_driver else R.string.admin_action_edit),
            onDismiss = {
                showForm = false
                onCancel()
            },
            onSubmit = {
                val titleRes = if (isCreate) R.string.admin_action_create else R.string.admin_action_save
                val bodyRes = if (isCreate) R.string.admin_dialog_create_body else R.string.admin_dialog_save_body
                pendingConfirmation = AdminConfirmation(
                    title = context.getString(titleRes),
                    message = context.getString(bodyRes, state.name),
                    confirmLabel = context.getString(R.string.admin_action_confirm),
                    onConfirm = {
                        pendingConfirmation = null
                        onSave()
                    },
                )
            },
            saving = state.saving,
            submitEnabled = !state.saving && !state.loading,
            submitLabel = stringResource(R.string.admin_action_accept),
        ) {
            OutlinedTextField(
                value = state.name,
                onValueChange = onNameChange,
                label = { Text(stringResource(R.string.drivers_name)) },
                enabled = !state.saving,
                modifier = Modifier.fillMaxWidth(),
            )
            // The number is optional, formatted with Brazilian phone mask.
            OutlinedTextField(
                value = state.displayedPhone,
                onValueChange = { onPhoneChange(filterPhoneDigits(it)) },
                visualTransformation = BrazilianPhoneVisualTransformation(),
                label = { Text(stringResource(R.string.drivers_phone)) },
                placeholder = { Text(stringResource(R.string.whatsapp_phone_placeholder)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                singleLine = true,
                enabled = state.phoneEnabled,
                modifier = Modifier.fillMaxWidth(),
            )
            if (state.isAdmin) {
                Text(stringResource(R.string.drivers_type_label), style = MaterialTheme.typography.labelLarge)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AdminChoiceChip(
                        selected = state.driverType == DriversViewModel.CASA,
                        onClick = { onDriverTypeChange(DriversViewModel.CASA) },
                        enabled = !state.saving,
                        label = if (state.driverType == DriversViewModel.CASA) "$casaLabel ✓" else casaLabel,
                    )
                    AdminChoiceChip(
                        selected = state.driverType == DriversViewModel.FLETERO,
                        onClick = { onDriverTypeChange(DriversViewModel.FLETERO) },
                        enabled = !state.saving,
                        label = if (state.driverType == DriversViewModel.FLETERO) "$fleteroLabel ✓" else fleteroLabel,
                    )
                }
            }
        }
    }

    }
    AdminConfirmDialog(
        confirmation = pendingConfirmation,
        onDismiss = { pendingConfirmation = null },
    )

    AdminResultDialog(
        outcome = state.outcome,
        onClose = onDismissOutcome,
    )
}

@Composable
fun DriversRoute(
    sessionKey: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: DriversViewModel = androidx.hilt.navigation.compose.hiltViewModel(key = sessionKey),
) {
    val state by viewModel.state.collectAsState()
    androidx.compose.runtime.LaunchedEffect(Unit) { viewModel.load() }
    androidx.activity.compose.BackHandler(enabled = true, onBack = onBack)
    DriversScreen(
        state = state,
        onBack = onBack,
        onRefresh = viewModel::load,
        onNameChange = viewModel::onNameChange,
        onPhoneChange = viewModel::onPhoneChange,
        onDriverTypeChange = viewModel::onDriverTypeChange,
        onSave = viewModel::save,
        onCancel = viewModel::cancelEdit,
        onEdit = viewModel::edit,
        onToggle = viewModel::toggle,
        onDelete = viewModel::delete,
        onDismissOutcome = viewModel::dismissOutcome,
        modifier = modifier,
    )
}
