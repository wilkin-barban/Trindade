package com.trindade.app.massas

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.text.style.TextAlign
import com.trindade.app.network.MassaIndividualLaunch
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.trindade.app.R

/** The one role name the API answers that may import anybody's seat. */
private const val ADMIN_ROLE = "Administrador"

/**
 * One day of the plant, no matter which screen wrote each box.
 *
 * The two sides are shown together because the question the operator asks is "what is missing", not "what did
 * I do": a reconciled row proves the ERP already has it, a pending row is the one to resend, and a row that only
 * exists in the ERP is either the tablet's work or a supply this screen must not import. The badge carries the
 * state, so reading the table does not require knowing which column came from where.
 */
@Composable
fun MassasUnifiedTable(
    state: MassasLaunchViewModel.UiState,
    onSend: (MassasUnifiedRow) -> Unit,
    onImport: (MassasUnifiedRow) -> Unit,
    onVerify: (MassasUnifiedRow) -> Unit = {},
    onCreateOperator: ((MassasUnifiedRow) -> Unit)? = null,
    /** Las filas ya filtradas por el trabajador elegido: el chip gobierna la tabla, no sólo una lista aparte. */
    rows: List<MassasUnifiedRow> = state.unifiedRows,
    /** Abrir los lanzamientos de una fila es leer; las acciones de cada uno son las de siempre. */
    canEdit: (MassaIndividualLaunch) -> Boolean = { true },
    onEdit: (MassaIndividualLaunch) -> Unit = {},
    onDelete: (MassaIndividualLaunch) -> Unit = {},
    onLockedOverride: (MassaIndividualLaunch) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val balance = massasBalance(rows)
    val viewer = state.currentUser
    val launches = state.dayView?.launches.orEmpty()
    val isAdmin = viewer?.role == ADMIN_ROLE
    val products = state.dayView?.products.orEmpty().map {
        AeroImportProduct(code = it.code, name = it.name, unitsPerBox = it.unitsPerBox)
    }

    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = stringResource(R.string.massas_unified_title),
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                color = MaterialTheme.colorScheme.onSurface,
            )

            if (rows.isEmpty()) {
                Text(
                    text = stringResource(R.string.massas_empty_day),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                BalanceBar(balance = balance, modifier = Modifier.fillMaxWidth())
                rows.forEach { row ->
                    val isInactive = row.operatorName in state.inactiveOperators
                    val canImport = canImportRow(
                        row = row,
                        viewerId = viewer?.id,
                        isAdmin = isAdmin,
                    )
                    val canCreate = canCreateOperatorRow(
                        row = row,
                        isAdmin = isAdmin,
                        isInactive = isInactive,
                    )
                    // Mandar al ERP y marcar «Na tablet» son actos del dueño del lanzamiento o de un
                    // administrador: la tabla muestra el día de todos, pero no opera el de cualquiera.
                    val canManagePending = canManagePendingRow(
                        row = row,
                        viewerId = viewer?.id,
                        isAdmin = isAdmin,
                    )
                    UnifiedRow(
                        row = row,
                        readOnly = state.isReadOnly,
                        verifying = row.launchIds.any { it in state.verifyingLaunchIds },
                        verifiedMissing = row.launchIds.any { it in state.verifiedMissingLaunchIds },
                        queueUncertain = row.launchIds.any { it in state.queueUncertainLaunchIds },
                        onVerify = { onVerify(row) },
                        canManagePending = canManagePending,
                        aeroReady = state.aeroReady,
                        sendEnabled = state.aeroReady && row.erpDispatchState == null &&
                            (row.launchIds.none { it in state.queueUncertainLaunchIds } || row.launchIds.any { it in state.verifiedMissingLaunchIds }) &&
                            row.launchIds.none { it in state.sendingLaunchIds || (it in state.dispatchedLaunchIds && it !in state.verifiedMissingLaunchIds) || it in state.verifyingLaunchIds },
                        isAdmin = isAdmin,
                        canImport = canImport,
                        canCreate = canCreate,
                        isInactive = isInactive,
                        importHint = massasImportHint(row, products),
                        onSend = { onSend(row) },
                        onImport = { onImport(row) },
                        onCreateOperator = { onCreateOperator?.invoke(row) },
                        launches = launches.filter { it.id in row.launchIds },
                        canEdit = canEdit,
                        onEdit = onEdit,
                        onDelete = onDelete,
                        onLockedOverride = onLockedOverride,
                    )
                }

            }
        }
    }
}

/**
 * What the day is missing, in one line.
 *
 * A difference of zero is said out loud instead of drawing nothing: "todo conciliado" is the answer the operator
 * came for, and an empty space reads as a failure to load.
 */
@Composable
private fun BalanceBar(balance: MassasBalance, modifier: Modifier = Modifier) {
    val difference = balance.difference
    val color = when {
        difference == 0 -> MaterialTheme.colorScheme.secondaryContainer
        difference < 0 -> MaterialTheme.colorScheme.errorContainer
        else -> MaterialTheme.colorScheme.tertiaryContainer
    }
    val text = when {
        difference == 0 -> stringResource(R.string.massas_balance_even)
        difference < 0 -> stringResource(R.string.massas_balance_missing, -difference)
        else -> stringResource(R.string.massas_balance_extra, difference)
    }
    Surface(
        shape = MaterialTheme.shapes.extraSmall,
        color = color,
        modifier = modifier,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
        )
    }
}

/**
 * One row: who, what, how many, and the one action that state allows.
 *
 * A box that does not fit whole is not importable, and the row says why: the plant's own seat stays in the ERP
 * untouched, inventing a half box would create a launch nobody counted, and the operator would otherwise be left
 * with a line and no explanation.
 */
@Composable
private fun UnifiedRow(
    row: MassasUnifiedRow,
    readOnly: Boolean,
    verifying: Boolean,
    verifiedMissing: Boolean,
    queueUncertain: Boolean = false,
    onVerify: () -> Unit,
    canManagePending: Boolean,
    aeroReady: Boolean,
    sendEnabled: Boolean,
    isAdmin: Boolean,
    canImport: Boolean,
    canCreate: Boolean,
    isInactive: Boolean,
    importHint: MassasImportHint?,
    onSend: () -> Unit,
    onImport: () -> Unit,
    onCreateOperator: () -> Unit,
    launches: List<MassaIndividualLaunch>,
    canEdit: (MassaIndividualLaunch) -> Boolean,
    onEdit: (MassaIndividualLaunch) -> Unit,
    onDelete: (MassaIndividualLaunch) -> Unit,
    onLockedOverride: (MassaIndividualLaunch) -> Unit = {},
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StateBadge(state = row.state)
            Spacer(modifier = Modifier.width(8.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = row.productName.ifBlank { row.productCode },
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = "${row.operatorName} · ${row.boxes} cx / ${row.units} un",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                // The number alone could read as closed boxes; the compact datum says one box is open, and only
                // when there is a remainder to say.
                if (row.openBoxUnits > 0) {
                    Text(
                        text = stringResource(R.string.massas_open_box_compact, row.openBoxUnits),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
            }
        }

        if (!readOnly && row.state == MassasRowState.PENDING_ERP) {
            // El motivo de «Enviar» deshabilitado se dice junto a los botones, y la incertidumbre manda
            // venga del servidor (`erpDispatchState`) o de la cola local persistida: en ambos casos el
            // viaje pudo grabar y la respuesta es verificar, no reenviar a ciegas.
            if (row.erpDispatchState == "uncertain" || (queueUncertain && !verifiedMissing)) {
                Text(stringResource(R.string.erp_uncertain_verify_first), style = MaterialTheme.typography.bodySmall)
            }
            if (verifiedMissing) Text(stringResource(R.string.massas_erp_verify_missing), style = MaterialTheme.typography.bodySmall)
            if (canManagePending && !aeroReady) {
                Text(
                    text = stringResource(R.string.erp_launch_needs_configuration),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            // Rejilla de acciones de la fila: dos columnas de igual ancho (weight 1f), en el orden de
            // lectura — Verificar no ERP | Enviar — y Editar | Excluir debajo, en MassasLaunchRowActions.
            // Antes cada acción era una pastilla suelta apilada en vertical y la tarjeta crecía una fila
            // por acción; ahora el bloque ocupa dos filas de 48 dp y las columnas no saltan entre estados:
            // sin Enviar, su columna queda vacía y Verificar no se estira.
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                GridActionButton(
                    label = stringResource(if (verifying) R.string.erp_verifying else R.string.erp_verify),
                    onClick = onVerify,
                    enabled = !verifying,
                    modifier = Modifier.weight(1f),
                )
                if (canManagePending) {
                    GridActionButton(
                        label = stringResource(R.string.massas_action_send),
                        onClick = onSend,
                        enabled = sendEnabled,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }
        if (!readOnly) {
            when (row.state) {
                MassasRowState.RECONCILED -> Unit
                // La fila pendiente ya dibujó sus acciones arriba, en la rejilla con Verificar no ERP.
                MassasRowState.PENDING_ERP -> Unit
                MassasRowState.ERP_ONLY -> when {
                    canImport -> {
                        GridActionButton(
                            label = stringResource(R.string.massas_action_import),
                            onClick = onImport,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    canCreate -> {
                        GridActionButton(
                            label = stringResource(R.string.massas_action_create_operator, row.operatorName),
                            onClick = onCreateOperator,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    isInactive -> {
                        Text(
                            text = stringResource(R.string.massas_operator_inactive),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    !isAdmin && row.ownerUserId == null -> {
                        Text(
                            text = stringResource(R.string.massas_operator_not_linked),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    else -> ImportHint(importHint)
                }
            }
        }
        // Las acciones del lanzamiento viven en su propia fila: la tarjeta «Lançamentos Individuais»
        // era la misma lista otra vez, con editar y borrar en lugar de las acciones del ERP. Una fila
        // del día es un registro, así que no hace falta desplegar nada para corregirlo.
        launches.forEach { launch ->
            MassasLaunchRowActions(
                state = row.state,
                launch = launch,
                canEdit = canEdit,
                onEdit = onEdit,
                onDelete = onDelete,
                isAdmin = isAdmin,
                onLockedOverride = onLockedOverride,
            )
        }
    }
}

/**
 * El botón de la rejilla de acciones de la fila (patrón `AdminSecondaryButton`): `OutlinedButton` con
 * contorno `outline`, contenido `primary` y `labelLarge` en una sola línea, con el objetivo táctil de 48 dp
 * pero sin el relleno vertical de la pastilla suelta — la altura es el mínimo táctil y el ancho lo manda la
 * columna que lo invoca (weight 1f o el ancho completo), así las acciones se alinean en una rejilla regular
 * en vez de apilarse. El estado deshabilitado lo dibuja el propio `OutlinedButton`, con el contorno
 * atenuado como en el patrón.
 */
@Composable
private fun GridActionButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.defaultMinSize(minHeight = 48.dp),
        enabled = enabled,
        border = BorderStroke(
            width = 1.dp,
            color = if (enabled) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.outline.copy(alpha = 0.38f),
        ),
        colors = ButtonDefaults.outlinedButtonColors(
            contentColor = MaterialTheme.colorScheme.primary,
        ),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            softWrap = false,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/**
 * The state as a coloured word.
 *
 * Colour alone would be invisible to a colour-blind operator and unreadable in the sun, so the badge is text
 * first and colour second; the tokens are the theme's, never a literal green or amber.
 */
@Composable
private fun StateBadge(state: MassasRowState) {
    val (label, container) = when (state) {
        MassasRowState.RECONCILED ->
            stringResource(R.string.massas_state_reconciled) to MaterialTheme.colorScheme.secondaryContainer
        MassasRowState.PENDING_ERP ->
            stringResource(R.string.massas_state_pending) to MaterialTheme.colorScheme.errorContainer
        MassasRowState.ERP_ONLY ->
            stringResource(R.string.massas_state_erp_only) to MaterialTheme.colorScheme.tertiaryContainer
    }
    Surface(
        shape = MaterialTheme.shapes.extraSmall,
        color = container,
        border = BorderStroke(1.dp, Color.Transparent),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier
                .heightIn(min = 20.dp)
                .padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

/**
 * Why this line offers no import action.
 *
 * The seat is real -- the plant recorded it -- so hiding it would be worse than explaining it. A stock exit and an
 * unknown product get their own sentence because they ask the operator for different things; a quantity that does
 * not fill whole boxes needs none, because the row already states the open box and its units once.
 */
@Composable
private fun ImportHint(hint: MassasImportHint?) {
    if (hint == null) return
    val text = when (hint) {
        // The row already says "1 caixa aberta · N un" above this hint: one datum, not two notes repeating the
        // same numbers. The remainder is the reason, and it is stated once.
        MassasImportHint.NOT_WHOLE_BOXES -> return
        MassasImportHint.UNKNOWN_PRODUCT -> stringResource(R.string.massas_import_hint_unknown_product)
        MassasImportHint.NOT_AN_ENTRY -> stringResource(R.string.massas_import_hint_not_an_entry)
    }
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
