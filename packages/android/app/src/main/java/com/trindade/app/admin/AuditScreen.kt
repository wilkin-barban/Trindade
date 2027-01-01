package com.trindade.app.admin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.trindade.app.R
import com.trindade.app.contract.models.AuditResponseLogsInner
import com.trindade.app.ui.components.HistoryErrorBanner
import com.trindade.app.ui.components.NavigationActionButton
import com.trindade.app.ui.resolve
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive


/**
 * Audit log management UI.
 *
 * Driven strictly by [AuditViewModel.UiState]. Admin-only surface mirroring the SPA
 * audit page: selectors for action and entity, positive user ID input, apply/clear filters,
 * 20-item paging controls, and rows with timestamp, actor, action badge, entity and
 * summarized/truncated details. Logs are never displayed during in-flight load or to unauthorized roles.
 */
@Composable
fun AuditScreen(
    state: AuditViewModel.UiState,
    onBack: () -> Unit,
    onActionChange: (String) -> Unit = {},
    onEntityTypeChange: (String) -> Unit = {},
    onUserIdChange: (String) -> Unit = {},
    onFromChange: (String) -> Unit = {},
    onToChange: (String) -> Unit = {},
    onApplyFilters: () -> Unit = {},
    onClearFilters: () -> Unit = {},
    onPreviousPage: () -> Unit = {},
    onNextPage: () -> Unit = {},
    onRetry: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    var actionMenuExpanded by remember { mutableStateOf(false) }
    var entityMenuExpanded by remember { mutableStateOf(false) }
    val expandedLogIds = remember { mutableStateMapOf<Int, Boolean>() }
    val auditKeyLabels = auditDetailKeyLabels()
    val auditKeyLabel: (String) -> String = { key -> auditKeyLabels[key] ?: humanizeAuditKey(key) }

    val actionValuesSource = state.actionOptions
        .filter { it.isNotBlank() }
        .ifEmpty { state.logs.map { it.action }.filter { it.isNotBlank() }.distinct() }
    val actionValues = if (
        state.actionInput.isNotBlank() && state.actionInput !in actionValuesSource
    ) {
        actionValuesSource + state.actionInput
    } else {
        actionValuesSource
    }
    val actionOptions = mutableListOf("" to stringResource(R.string.admin_audit_all))
    for (value in actionValues) {
        actionOptions += value to auditActionLabel(value)
    }

    val entityValuesSource = state.entityTypeOptions
        .filter { it.isNotBlank() }
        .ifEmpty { state.logs.map { it.entityType }.filter { it.isNotBlank() }.distinct() }
    val entityValues = if (
        state.entityTypeInput.isNotBlank() && state.entityTypeInput !in entityValuesSource
    ) {
        entityValuesSource + state.entityTypeInput
    } else {
        entityValuesSource
    }
    val entityOptions = mutableListOf("" to stringResource(R.string.admin_audit_all))
    for (value in entityValues) {
        entityOptions += value to auditEntityLabel(value)
    }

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
            Text(stringResource(R.string.admin_section_audit), style = MaterialTheme.typography.titleLarge)
        }

        if (state.loading) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator()
                Text(stringResource(R.string.admin_loading))
            }
        }

        state.error?.let { error ->
            HistoryErrorBanner(message = error.resolve(), onRetry = onRetry)
        }

        if (!state.isAdmin && !state.loading) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    stringResource(R.string.admin_audit_restricted_title),
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.error,
                )
                Text(
                    stringResource(R.string.admin_audit_admin_only),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        if (state.isAdmin && !state.loading) {
            // Filters section
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainer,
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val currentActionLabel = actionOptions.firstOrNull { it.first == state.actionInput }?.second
                        ?: state.actionInput.ifEmpty { stringResource(R.string.admin_audit_all) }
                    Box(modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { actionMenuExpanded = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 48.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(stringResource(R.string.admin_audit_action_label, currentActionLabel))
                                Text("▼", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        DropdownMenu(
                            expanded = actionMenuExpanded,
                            onDismissRequest = { actionMenuExpanded = false },
                        ) {
                            actionOptions.forEach { (value, label) ->
                                DropdownMenuItem(
                                    text = { Text(label) },
                                    onClick = {
                                        actionMenuExpanded = false
                                        onActionChange(value)
                                    },
                                )
                            }
                        }
                    }

                    val currentEntityLabel = entityOptions.firstOrNull { it.first == state.entityTypeInput }?.second
                        ?: state.entityTypeInput.ifEmpty { stringResource(R.string.admin_audit_all) }
                    Box(modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { entityMenuExpanded = true },
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 48.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(stringResource(R.string.admin_audit_entity_label, currentEntityLabel))
                                Text("▼", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        DropdownMenu(
                            expanded = entityMenuExpanded,
                            onDismissRequest = { entityMenuExpanded = false },
                        ) {
                            entityOptions.forEach { (value, label) ->
                                DropdownMenuItem(
                                    text = { Text(label) },
                                    onClick = {
                                        entityMenuExpanded = false
                                        onEntityTypeChange(value)
                                    },
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = state.userIdInput,
                        onValueChange = onUserIdChange,
                        label = { Text(stringResource(R.string.admin_audit_user_id)) },
                        placeholder = { Text(stringResource(R.string.admin_audit_user_id_placeholder)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth(),
                    )

                    OutlinedTextField(
                        value = state.fromInput,
                        onValueChange = onFromChange,
                        label = { Text(stringResource(R.string.admin_audit_from)) },
                        placeholder = { Text(stringResource(R.string.admin_audit_date_placeholder)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp),
                    )

                    OutlinedTextField(
                        value = state.toInput,
                        onValueChange = onToChange,
                        label = { Text(stringResource(R.string.admin_audit_to)) },
                        placeholder = { Text(stringResource(R.string.admin_audit_date_placeholder)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp),
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = onApplyFilters,
                            modifier = Modifier
                                .weight(1f)
                                .defaultMinSize(minHeight = 48.dp),
                        ) {
                            Text(stringResource(R.string.admin_audit_filter))
                        }
                        OutlinedButton(
                            onClick = onClearFilters,
                            modifier = Modifier
                                .weight(1f)
                                .defaultMinSize(minHeight = 48.dp),
                        ) {
                            Text(stringResource(R.string.admin_audit_clear))
                        }
                    }
                }
            }

            // Audit rows or empty state
            if (state.logs.isEmpty()) {
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surfaceContainer,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(32.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = stringResource(R.string.admin_audit_empty),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            } else {
                state.logs.forEach { log ->
                    Card(
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = formatAuditTimestamp(log.createdAt),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(
                                    text = formatAuditActor(log.displayName, log.userId, stringResource(R.string.admin_audit_actor_unknown)),
                                    style = MaterialTheme.typography.titleSmall,
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = auditActionLabel(log.action),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                Text("•", color = MaterialTheme.colorScheme.onSurfaceVariant)
                                val entityText = if (log.entityId != null) {
                                    "${auditEntityLabel(log.entityType)} #${log.entityId}"
                                } else {
                                    auditEntityLabel(log.entityType)
                                }
                                Text(
                                    text = entityText,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }

                            val isExpanded = expandedLogIds[log.id] ?: false
                            val detailsSummary = summarizeAuditDetails(log.details, auditKeyLabel)
                            val isTruncated = isAuditDetailsTruncated(log.details, auditKeyLabel)

                            Text(
                                text = stringResource(R.string.admin_audit_details, detailsSummary),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )

                            if (isExpanded) {
                                val fullDetails = formatAuditFullDetails(log.details, auditKeyLabel)
                                if (fullDetails.isNotBlank()) {
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        text = fullDetails,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                            }

                            if (isTruncated) {
                                TextButton(
                                    onClick = { expandedLogIds[log.id] = !isExpanded },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp, minWidth = 48.dp),
                                ) {
                                    Text(if (isExpanded) stringResource(R.string.admin_audit_hide_details) else stringResource(R.string.admin_audit_show_details))
                                }
                            }

                            log.ipAddress?.let { ip ->
                                Text(
                                    text = stringResource(R.string.admin_audit_ip, ip),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }

            // Pagination (D4: sin registros no se dibuja; el vacio ya lo dijo)
            if (state.total > 0) Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val recordLabel = if (state.total == 1) {
                    stringResource(R.string.admin_audit_record_one, state.total)
                } else {
                    stringResource(R.string.admin_audit_record_other, state.total)
                }
                Text(
                    text = "$recordLabel — ${stringResource(R.string.admin_audit_page, state.page, state.totalPages)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (state.totalPages > 1) Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = onPreviousPage,
                        enabled = state.canGoPrevious,
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 48.dp),
                    ) {
                        Text(stringResource(R.string.admin_audit_previous))
                    }
                    OutlinedButton(
                        onClick = onNextPage,
                        enabled = state.canGoNext,
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 48.dp),
                    ) {
                        Text(stringResource(R.string.admin_audit_next))
                    }
                }
            }
        }
    }
}

internal fun formatAuditTimestamp(
    iso: String,
    zoneId: ZoneId = ZoneId.systemDefault(),
): String {
    if (iso.isBlank()) return "—"
    return runCatching {
        val normalized = iso.trim().replace(' ', 'T')
        val formattedIso = if (normalized.endsWith("Z") || normalized.contains('+')) normalized else normalized + "Z"
        val instant = Instant.parse(formattedIso)
        val formatter = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss")
            .withZone(zoneId)
        formatter.format(instant)
    }.getOrElse { iso }
}

internal fun formatAuditActor(
    displayName: String?,
    userId: Int?,
    unknownLabel: String = "—",
): String {
    return when {
        !displayName.isNullOrBlank() -> displayName
        userId != null -> "#$userId"
        else -> unknownLabel
    }
}

@Composable
internal fun auditActionLabel(action: String): String = when (action.lowercase()) {
    "login" -> stringResource(R.string.admin_audit_action_login)
    "logout" -> stringResource(R.string.admin_audit_action_logout)
    "create" -> stringResource(R.string.admin_audit_action_create)
    "update" -> stringResource(R.string.admin_audit_action_update)
    "delete" -> stringResource(R.string.admin_audit_action_delete)
    "upload" -> stringResource(R.string.admin_audit_action_upload)
    "refresh" -> stringResource(R.string.admin_audit_action_refresh)
    "activate" -> stringResource(R.string.admin_audit_action_activate)
    "deactivate" -> stringResource(R.string.admin_audit_action_deactivate)
    "edit" -> stringResource(R.string.admin_audit_action_edit)
    "register" -> stringResource(R.string.admin_audit_action_register)
    "reauth" -> stringResource(R.string.admin_audit_action_reauth)
    "reauth_failed" -> stringResource(R.string.admin_audit_action_reauth_failed)
    "erp_lock_override" -> stringResource(R.string.admin_audit_action_erp_lock_override)
    "erp_vault_update" -> stringResource(R.string.admin_audit_action_erp_vault_update)
    "erp_vault_delete" -> stringResource(R.string.admin_audit_action_erp_vault_delete)
    "erp_vault_credential_sync", "ep_vault_credential_sync" ->
        stringResource(R.string.admin_audit_action_erp_vault_credential_sync)
    else -> action
}

@Composable
internal fun auditEntityLabel(entityType: String): String = when (entityType.lowercase()) {
    "auth" -> stringResource(R.string.admin_audit_entity_auth)
    "report" -> stringResource(R.string.admin_audit_entity_report)
    "photo" -> stringResource(R.string.admin_audit_entity_photo)
    "loading" -> stringResource(R.string.admin_audit_entity_loading)
    "category" -> stringResource(R.string.admin_audit_entity_category)
    "task" -> stringResource(R.string.admin_audit_entity_task)
    "product" -> stringResource(R.string.admin_audit_entity_product)
    "driver" -> stringResource(R.string.admin_audit_entity_driver)
    "vehicle" -> stringResource(R.string.admin_audit_entity_vehicle)
    "user" -> stringResource(R.string.admin_audit_entity_user)
    "loading_batch" -> stringResource(R.string.admin_audit_entity_loading_batch)
    "aero_vault" -> stringResource(R.string.admin_audit_entity_aero_vault)
    "salida_movement" -> stringResource(R.string.admin_audit_entity_salida_movement)
    "massa_launch" -> stringResource(R.string.admin_audit_entity_massa_launch)
    "loading_schedule" -> stringResource(R.string.admin_audit_entity_loading_schedule)
    "time_slot" -> stringResource(R.string.admin_audit_entity_time_slot)
    "stock_count" -> stringResource(R.string.admin_audit_entity_stock_count)
    else -> entityType
}

/**
 * Las claves de detalle de auditoría en el idioma de la app (D4).
 *
 * El servidor guarda el detalle como JSON con claves en inglés (`scheduleDate`,
 * `timeSlot`) y la tarjeta las mostraba tal cual. Las conocidas se traducen; una
 * desconocida se humaniza (camelCase/snake_case a palabras) en vez de filtrar la
 * clave cruda, que es lo que un lector no técnico no puede interpretar.
 */
@Composable
internal fun auditDetailKeyLabels(): Map<String, String> = mapOf(
    "scheduleDate" to stringResource(R.string.admin_audit_key_schedule_date),
    "timeSlot" to stringResource(R.string.admin_audit_key_time_slot),
    "driverId" to stringResource(R.string.admin_audit_key_driver),
    "vehicleId" to stringResource(R.string.admin_audit_key_vehicle),
    "reportId" to stringResource(R.string.admin_audit_key_report),
    "categoryId" to stringResource(R.string.admin_audit_key_category),
    "taskId" to stringResource(R.string.admin_audit_key_task),
    "userId" to stringResource(R.string.admin_audit_key_user),
    "username" to stringResource(R.string.admin_audit_key_username),
    "displayName" to stringResource(R.string.admin_audit_key_display_name),
    "name" to stringResource(R.string.admin_audit_key_name),
    "namePt" to stringResource(R.string.admin_audit_key_name_pt),
    "nameEs" to stringResource(R.string.admin_audit_key_name_es),
    "phone" to stringResource(R.string.admin_audit_key_phone),
    "driverType" to stringResource(R.string.admin_audit_key_driver_type),
    "licensePlate" to stringResource(R.string.admin_audit_key_license_plate),
    "description" to stringResource(R.string.admin_audit_key_description),
    "sortOrder" to stringResource(R.string.admin_audit_key_sort_order),
    "isActive" to stringResource(R.string.admin_audit_key_active),
    "active" to stringResource(R.string.admin_audit_key_active),
    "turno" to stringResource(R.string.admin_audit_key_shift),
    "shift" to stringResource(R.string.admin_audit_key_shift),
    "date" to stringResource(R.string.admin_audit_key_date),
    "reportDate" to stringResource(R.string.admin_audit_key_date),
    "notes" to stringResource(R.string.admin_audit_key_notes),
    "temperature" to stringResource(R.string.admin_audit_key_temperature),
    "temperatureReadings" to stringResource(R.string.admin_audit_key_readings),
    "readings" to stringResource(R.string.admin_audit_key_readings),
    "productCode" to stringResource(R.string.admin_audit_key_product),
    "product" to stringResource(R.string.admin_audit_key_product),
    "quantity" to stringResource(R.string.admin_audit_key_quantity),
    "boxes" to stringResource(R.string.admin_audit_key_boxes),
    "units" to stringResource(R.string.admin_audit_key_units),
    "status" to stringResource(R.string.admin_audit_key_status),
    "role" to stringResource(R.string.admin_audit_key_role),
    "roleId" to stringResource(R.string.admin_audit_key_role),
    "filename" to stringResource(R.string.admin_audit_key_file),
    "fileName" to stringResource(R.string.admin_audit_key_file),
    "size" to stringResource(R.string.admin_audit_key_size),
    "mimeType" to stringResource(R.string.admin_audit_key_type),
    "type" to stringResource(R.string.admin_audit_key_type),
    "categoryType" to stringResource(R.string.admin_audit_key_type),
    "taskType" to stringResource(R.string.admin_audit_key_type),
)

/** Una clave desconocida como palabras legibles, nunca la clave cruda. */
internal fun humanizeAuditKey(key: String): String {
    val words = key
        .replace(Regex("([a-z0-9])([A-Z])"), "$1 $2")
        .replace('_', ' ')
        .replace('-', ' ')
        .trim()
        .lowercase()
    return words.replaceFirstChar { it.uppercase() }
}

internal fun summarizeAuditDetails(details: String?, labelFor: (String) -> String = { it }): String {
    if (details.isNullOrBlank()) return "—"
    val trimmed = details.trim()
    return runCatching {
        val element = Json.parseToJsonElement(trimmed)
        if (element is JsonObject) {
            if (element.isEmpty()) {
                "—"
            } else {
                val preview = element.entries.take(2).joinToString(", ") { (k, v) ->
                    val valueStr = if (v is JsonPrimitive && v.isString) v.content else v.toString()
                    "${labelFor(k)}: $valueStr"
                }
                if (preview.length > 60) preview.take(57) + "..." else preview
            }
        } else {
            if (trimmed.length > 60) trimmed.take(57) + "..." else trimmed
        }
    }.getOrElse {
        if (trimmed.length > 60) trimmed.take(57) + "..." else trimmed
    }
}

internal fun isAuditDetailsTruncated(details: String?, labelFor: (String) -> String = { it }): Boolean {
    if (details.isNullOrBlank()) return false
    val trimmed = details.trim()
    return runCatching {
        val element = Json.parseToJsonElement(trimmed)
        if (element is JsonObject) {
            if (element.isEmpty()) return@runCatching false
            if (element.size > 2) return@runCatching true
            val preview = element.entries.take(2).joinToString(", ") { (k, v) ->
                val valueStr = if (v is JsonPrimitive && v.isString) v.content else v.toString()
                "${labelFor(k)}: $valueStr"
            }
            preview.length > 60
        } else {
            trimmed.length > 60
        }
    }.getOrElse {
        trimmed.length > 60
    }
}

internal fun formatAuditFullDetails(details: String?, labelFor: (String) -> String = { it }): String {
    if (details.isNullOrBlank()) return ""
    val trimmed = details.trim()
    return runCatching {
        val element = Json.parseToJsonElement(trimmed)
        if (element is JsonObject) {
            if (element.isEmpty()) {
                ""
            } else {
                element.entries.joinToString("\n") { (k, v) ->
                    val valueStr = if (v is JsonPrimitive && v.isString) v.content else v.toString()
                    "${labelFor(k)}: $valueStr"
                }
            }
        } else {
            trimmed
        }
    }.getOrElse {
        trimmed
    }
}

@Composable
fun AuditRoute(
    sessionKey: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: AuditViewModel = androidx.hilt.navigation.compose.hiltViewModel(key = sessionKey),
) {
    val state by viewModel.state.collectAsState()
    androidx.compose.runtime.LaunchedEffect(Unit) { viewModel.load() }
    androidx.activity.compose.BackHandler(enabled = true, onBack = onBack)
    AuditScreen(
        state = state,
        onBack = onBack,
        onActionChange = viewModel::onActionChange,
        onEntityTypeChange = viewModel::onEntityTypeChange,
        onUserIdChange = viewModel::onUserIdChange,
        onFromChange = viewModel::onFromChange,
        onToChange = viewModel::onToChange,
        onApplyFilters = viewModel::applyFilters,
        onClearFilters = viewModel::clearFilters,
        onPreviousPage = viewModel::previousPage,
        onNextPage = viewModel::nextPage,
        onRetry = viewModel::retry,
        modifier = modifier,
    )
}
