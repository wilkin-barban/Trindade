package com.trindade.app.massas

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.trindade.app.R
import com.trindade.app.aero.shouldShowErpSlowNotice
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.ui.BrazilianPhoneVisualTransformation
import com.trindade.app.ui.components.AdminSecondaryButton
import com.trindade.app.ui.components.HelpSection
import com.trindade.app.ui.components.ModuleHelpButton
import com.trindade.app.ui.UiText
import com.trindade.app.ui.components.ActionResultDialog
import com.trindade.app.ui.components.ModuleHelpDialog
import com.trindade.app.ui.components.ModuleHistoryButton
import com.trindade.app.ui.resolve
import com.trindade.app.ui.filterPhoneDigits
import com.trindade.app.ui.components.AppAlertDialog
import com.trindade.app.ui.theme.TrindadeElevation
import androidx.compose.ui.platform.testTag

@Composable
internal fun MassasLaunchProductRow(
    product: MassaCatalogItem,
    alreadyBoxes: Int,
    alreadyUnits: Int,
    boxesStr: String,
    onQuantityChange: (String) -> Unit,
) {
    val boxes = boxesStr.toIntOrNull() ?: 0
    val calculatedUnits = boxes * product.unitsPerBox
    val safeBoxes = boxes.coerceAtLeast(0)
    val dayBoxes = alreadyBoxes + safeBoxes
    val dayUnits = alreadyUnits + safeBoxes * product.unitsPerBox

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                color = if (boxes > 0) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent,
                shape = MaterialTheme.shapes.extraSmall,
            )
            .padding(horizontal = 8.dp, vertical = 6.dp)
            .testTag("massas-launch-product-${product.code}"),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = product.name,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${product.unitsPerBox} un/cx",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (calculatedUnits > 0) {
                    Text(
                        text = "= $calculatedUnits un",
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            Text(
                text = stringResource(R.string.massas_already_launched_today) +
                    ": $alreadyBoxes cx / $alreadyUnits un",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("massas-already-${product.code}"),
            )
            Text(
                text = stringResource(R.string.massas_day_total) +
                    ": $dayBoxes cx / $dayUnits un",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.testTag("massas-day-total-${product.code}"),
            )
        }

        Column(horizontalAlignment = Alignment.End) {
            Text(
                text = stringResource(R.string.massas_this_shipment),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = boxesStr,
                onValueChange = onQuantityChange,
                placeholder = { Text("0", style = MaterialTheme.typography.bodyMedium) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier
                    .width(90.dp)
                    .height(52.dp),
                shape = MaterialTheme.shapes.extraSmall,
            )
        }
    }
}

/**
 * La barra de lanzamiento: el resumen y las dos acciones, siempre al pie.
 *
 * Vive fuera del scroll a propósito. El botón que confirma el día no puede depender de cuántos productos haya:
 * con diez bloques abiertos el operario tenía que bajar hasta el final para lanzar, y en una tablet de planta eso
 * es un viaje de ida y vuelta por cada día.
 */
@Composable
internal fun MassasLaunchBar(
    hasAnyQuantity: Boolean,
    isSubmitting: Boolean,
    erpWaitSeconds: Int? = null,
    onCancelErpWait: () -> Unit = {},
    onClear: () -> Unit,
    onLaunch: () -> Unit,
    modifier: Modifier = Modifier,
    /**
     * Sin acceso ERP configurado no hay lanzamiento que ofrecer.
     *
     * El botón se apaga y el motivo se lee debajo, con el camino a la tarjeta donde la senha se configura:
     * antes el lanzamiento se creaba igual y el «no configurado» llegaba después del hecho, que es la mitad
     * del incidente que esta remediación cierra.
     */
    aeroReady: Boolean = true,
    onConfigureErp: () -> Unit = {},
    launchedBoxes: Int = 0,
    launchedUnits: Int = 0,
    shipmentBoxes: Int = 0,
    shipmentUnits: Int = 0,
) {

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .testTag(MASSAS_LAUNCH_BAR_TAG),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shadowElevation = TrindadeElevation.bottomBar,
    ) {
      Column {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(top = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            MassasLaunchBarTotal(
                label = stringResource(R.string.massas_already_launched_today),
                value = "$launchedBoxes cx / $launchedUnits un",
                tag = "massas-launch-already",
            )
            MassasLaunchBarTotal(
                label = stringResource(R.string.massas_this_shipment),
                value = "$shipmentBoxes cx / $shipmentUnits un",
                tag = "massas-launch-shipment",
            )
            MassasLaunchBarTotal(
                label = stringResource(R.string.massas_day_total),
                value = "${launchedBoxes + shipmentBoxes} cx / ${launchedUnits + shipmentUnits} un",
                tag = "massas-launch-day-total",
            )
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedButton(
                onClick = onClear,
                enabled = hasAnyQuantity && !isSubmitting,
                modifier = Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 48.dp),
            ) {
                Text(stringResource(R.string.massas_clear), style = MaterialTheme.typography.labelLarge)
            }

            Button(
                onClick = onLaunch,
                enabled = hasAnyQuantity && !isSubmitting && aeroReady,
                modifier = Modifier
                    .weight(2f)
                    .defaultMinSize(minHeight = 48.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                    disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                ),
            ) {
                if (isSubmitting) {
                    CircularProgressIndicator(
                        color = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        // El contador es lo que separa «está enviando» de «se colgó»: un número que sube se puede
                        // leer; un botón gris no dice nada.
                        text = erpWaitSeconds?.let { stringResource(R.string.massas_erp_sending, it) }
                            ?: stringResource(R.string.massas_submitting),
                    )
                } else {
                    Text(
                        text = stringResource(R.string.massas_submit),
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                    )
                }
            }
        }

        // Sin la integración, la barra lo dice donde el pulgar ya está: el motivo, y el botón que lleva a la
        // tarjeta donde se configura. Un «Lançar» apagado sin esta línea sería el mismo silencio que el
        // botón de verificar daba antes de esta remediación.
        if (!aeroReady) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.erp_launch_needs_configuration),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    onClick = onConfigureErp,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                ) {
                    Text(stringResource(R.string.erp_configure_access), style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        if (!hasAnyQuantity && !isSubmitting) {
            Text(
                text = stringResource(R.string.launch_disabled_reason),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 12.dp)
                    .testTag("massas-launch-disabled-reason"),
            )
        }

        // Capa 2: a los quince segundos el operario tiene que poder decidir. Abandonar no pierde nada: el
        // lanzamiento ya está guardado y su pendiente en la cola.
        val slow = erpWaitSeconds != null && shouldShowErpSlowNotice(erpWaitSeconds)
        if (isSubmitting && slow) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.massas_erp_slow),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    onClick = onCancelErpWait,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                ) {
                    Text(stringResource(R.string.massas_erp_cancel_wait), style = MaterialTheme.typography.labelLarge)
                }
            }
        }
      }
    }
}

/** El tag con el que un test encuentra la barra fija y comprueba que no se mueve. */
const val MASSAS_LAUNCH_BAR_TAG: String = "massas-launch-bar"

@Composable
private fun MassasLaunchBarTotal(label: String, value: String, tag: String) {
    Column {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier.testTag(tag),
        )
    }
}

enum class MassasOrigin {
    /** Se entró por la pestaña de lanzamiento: grilla, confirmación y barra. */
    LAUNCH,

    /** Se entró desde el histórico: producción, lanzamientos, resumen y el share del día. */
    HISTORY,
}

/**
 * Si el día muestra su cuerpo -- producción, filas, filtros, resumen -- o sólo el mensaje que se comparte.
 *
 * En el histórico, una fecha pasada no se opera: debajo del encabezado con sus fechas queda el bloque de WhatsApp
 * y nada más. Hoy, que es el día que se lee y se corrige, conserva el cuerpo completo. El lanzamiento no entra en
 * esta pregunta: su pantalla no monta el bloque del histórico.
 */
internal fun massasHistoryShowsDayBody(origin: MassasOrigin, readOnly: Boolean): Boolean =
    origin == MassasOrigin.LAUNCH || !readOnly

/**
 * La cabecera de la pestaña de lanzamiento, con el mismo patrón visual que `SalidaHeader`: título del módulo
 * en `titleLarge` negrita y la fecha en `bodySmall` a la izquierda; a la derecha, en una fila de 8 dp, el
 * botón de histórico (solo cuando la grilla es del lanzamiento y el día no es de solo lectura, la condición
 * que ya gobernaba su visibilidad) y el de ayuda.
 *
 * La frase del módulo (`massas_tagline`) ya no vive en esta cabecera: Saída no muestra la suya acá, y la
 * frase sigue en uso en el Dashboard y como subtítulo del diálogo de ayuda de este mismo módulo.
 */
@Composable
internal fun MassasHeader(
    date: String,
    showHistory: Boolean,
    onOpenHistory: () -> Unit,
    onHelp: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // El título de Massas es más largo que el de Saída («Saída / Baixa»): sin el peso, la columna lo
        // dibuja a su ancho intrínseco y exprime los botones de la derecha hasta recortar «Ajuda». Con
        // weight(1f) el título parte en dos líneas y las acciones conservan su tamaño, como en Saída.
        Column(modifier = Modifier.weight(1f)) {
            Text(
                stringResource(R.string.massas_title),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(date, style = MaterialTheme.typography.bodySmall)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (showHistory) {
                ModuleHistoryButton(onClick = onOpenHistory)
            }
            ModuleHelpButton(onClick = onHelp)
        }
    }
}

/**
 * Si esta visita ofrece el sync del espejo del ERP.
 *
 * Dos hechos, y los dos tienen que valer: la pantalla es el histórico (el lanzamiento no sincroniza, lanza) y el
 * día está abierto. Preguntar sólo por el origen dejaba el botón a la vista en una fecha pasada, que es un día que
 * el servidor va a rechazar.
 */
@Composable
fun MassasLaunchScreen(
    viewModel: MassasLaunchViewModel,
    onNavigateToHistory: () -> Unit,
    onBackToHistory: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    /** El camino a la tarjeta de integración, para el motivo que la barra muestra sin acceso ERP. */
    onOpenIntegration: () -> Unit = {},
    /**
     * De dónde se entró. No se deduce de [onBackToHistory]: hoy abierto desde el histórico también vuelve al
     * histórico y, aun así, tiene que mostrar las operaciones del día y su share.
     */
    origin: MassasOrigin = if (onBackToHistory != null) MassasOrigin.HISTORY else MassasOrigin.LAUNCH,
    /**
     * Qué hacer cuando el día abierto desde el historial pide otra fecha.
     *
     * Nulo carga el día en este mismo ViewModel. La pantalla que sí guarda el día -- `MainActivity` -- pasa su
     * propio callback para que el día pedido sobreviva a salir de la pestaña y volver: el efecto que relee el
     * día mira ese estado y no lo que el ViewModel alcanzó a mostrar.
     */
    onSelectDay: ((String) -> Unit)? = null,
    /**
     * Las fechas que el archivo del servidor reportó, para los chips del día abierto desde el historial.
     *
     * Vacía mientras la lectura no llega, o cuando esta superficie es la pestaña de lanzamiento: en los dos
     * casos el encabezado dibuja hoy y el archivo, y las anteriores aparecen cuando el servidor las dice.
     */
    historyDates: List<String> = emptyList(),
) {
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current
    val clipboardManager = LocalClipboardManager.current
    val lifecycleOwner = LocalLifecycleOwner.current

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.onScreenActive(true)
            } else if (event == Lifecycle.Event.ON_PAUSE) {
                viewModel.onScreenActive(false)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            viewModel.onScreenActive(false)
        }
    }

    val helpSections = listOf(
        HelpSection(
            title = stringResource(R.string.help_massas_step1_title),
            description = stringResource(R.string.help_massas_step1_desc),
        ),
        HelpSection(
            title = stringResource(R.string.help_massas_step2_title),
            description = stringResource(R.string.help_massas_step2_desc),
        ),
        HelpSection(
            title = stringResource(R.string.help_massas_step3_title),
            description = stringResource(R.string.help_massas_step3_desc),
        ),
    )

    // La pantalla son dos piezas: el cuerpo que scrollea y la barra de lanzamiento, que no se mueve. Con diez
    // productos y todos los pasos abiertos, Limpar/Lançar tienen que seguir donde el pulgar los dejó -- es lo
    // que Salida ya hacía y lo que este módulo decía en sus comentarios sin serlo.
    Column(modifier = modifier.fillMaxSize()) {
    Column(
        modifier = Modifier
            .weight(1f)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // Encabezado. El día que abre el historial no es una subpantalla del lanzamiento: es una vista del
        // archivo, y por eso lleva el nombre del archivo, el Voltar a la lista -- hoy también, que era el caso
        // sin salida visible -- y sus fechas rápidas. La barra del lanzamiento queda tal cual para la pestaña.
        if (onBackToHistory != null) {
            MassasHistoryDayHeader(
                today = MassasLaunchViewModel.saopauloToday(),
                selectedDate = state.date,
                historyDates = historyDates,
                onSelectDate = onSelectDay ?: viewModel::loadDay,
                onOpenList = onBackToHistory,
                onHelp = { viewModel.toggleHelpDialog(true) },
            )
        } else {
            // La pestaña de lanzamiento lleva la cabecera común de módulo (título, fecha y acciones a la
            // derecha), la misma que dibuja Saída. La grilla es del lanzamiento: la vista de día que abre el
            // historial no la monta, y por eso el botón de histórico solo aparece con ese origen y sin solo
            // lectura, como ya pasaba con la fila de acciones anterior.
            MassasHeader(
                date = state.date,
                showHistory = origin == MassasOrigin.LAUNCH && !state.isReadOnly,
                onOpenHistory = onNavigateToHistory,
                onHelp = { viewModel.toggleHelpDialog(true) },
            )
        }

        MassasActionResults(
            notice = state.noticeMessage,
            dialog = state.resultDialogMessage,
            dialogIsSuccess = state.resultDialogIsSuccess,
            onClearNotice = { viewModel.clearNotice() },
            onDismissDialog = {
                // A8: como en la web, aceptar el resultado de un lanzamiento lleva al histórico del módulo. Se
                // consulta antes de cerrar, porque cerrar consume la marca.
                val follows = viewModel.resultDialogFollowsLaunch()
                viewModel.dismissResultDialog()
                if (follows && origin == MassasOrigin.LAUNCH) onNavigateToHistory()
            },
        )

        // La temporal del operario recién creado, una sola vez: copiarla o anotarla acá, porque
        // al cerrar el diálogo se limpia del estado y el servidor no la vuelve a mostrar.
        val operatorTemporary = state.operatorTemporaryPassword
        if (operatorTemporary != null) {
            val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
            AppAlertDialog(
                onDismissRequest = { viewModel.dismissOperatorTemporaryPassword() },
                title = { Text(stringResource(R.string.temporary_password_title)) },
                text = {
                    Text(
                        stringResource(
                            R.string.massas_operator_temporary_body,
                            state.operatorTemporaryDisplayName.orEmpty(),
                            state.operatorTemporaryUsername.orEmpty(),
                            operatorTemporary,
                        ),
                    )
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            clipboard.setText(
                                androidx.compose.ui.text.AnnotatedString(operatorTemporary),
                            )
                        },
                    ) {
                        Text(stringResource(R.string.temporary_password_copy))
                    }
                },
                dismissButton = {
                    TextButton(onClick = { viewModel.dismissOperatorTemporaryPassword() }) {
                        Text(stringResource(R.string.temporary_password_close))
                    }
                },
            )
        }

        if (state.errorMessage != null) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "⚠ " + (state.errorMessage?.resolve() ?: ""),
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(
                        onClick = { viewModel.clearError() },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.massas_close),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                    }
                }
            }
        }

        // La fecha y su única acción: el día de la planta se lee desde el ERP y se guarda en el backend.
        // La cabecera se lleva la acción y la hora del último intento, en el mismo alto que la fila de la
        // fecha: antes había un botón aquí y una tarjeta entera debajo, los dos refrescando lo mismo.
        // PASO 1: Data de Produção e sincronização com o ERP.
        // En un día pasado ni siquiera esta tarjeta: el encabezado con sus fechas y el mensaje alcanzan. Hoy (y el
        // lanzamiento) conservan la fecha, la última lectura y el sync que corresponda.
        if (massasHistoryShowsDayBody(origin, state.isReadOnly)) {
            MassasDayHeader(
                date = state.date,
                syncedAt = state.aeroSyncedAt,
                isSyncing = state.isSyncingAero,
                // El sync del espejo es del histórico y sólo de un día abierto: el lanzamiento lanza y el día se
                // consulta donde se lee, pero un día pasado no se sincroniza.
                onSync = null,
                readOnly = state.isReadOnly,
            )
        }

        // PASO 2 es del lanzamiento: la vista de día del historial no pide cantidades, sólo lee el día.
        if (origin == MassasOrigin.LAUNCH && !state.isReadOnly) {
            // PASO 2: Lançar Produção por Caixas (cálculo e inputs)
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        text = stringResource(R.string.massas_launch_by_boxes),
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )

                    val dayProducts = state.dayView?.products.orEmpty().associateBy { it.code }
                    STANDARD_MASSAS.forEach { product ->
                        val already = dayProducts[product.code]
                        MassasLaunchProductRow(
                            product = product,
                            alreadyBoxes = already?.totalBoxes ?: 0,
                            alreadyUnits = already?.totalUnits ?: 0,
                            boxesStr = state.quantities[product.code] ?: "",
                            onQuantityChange = { viewModel.onQuantityChange(product.code, it) },
                        )
                    }

                }
            }
        }

        // Del PASO 3 al PASO 6 la pantalla es el histórico del día: producción, lanzamientos, resumen y el
        // mensaje que se comparte. El lanzamiento se queda con la grilla, la confirmación y la barra sticky.
        if (origin == MassasOrigin.HISTORY) {
        // Un día pasado es el registro de lo que la planta hizo: debajo del encabezado y sus fechas queda
        // únicamente el mensaje que se comparte. Sin producción, sin filas, sin filtros, sin importar y sin
        // sincronizar. D4: el día vacío es un solo estado vacío, sin bloque de compartir apagado.
        if (!massasHistoryShowsDayBody(origin, state.isReadOnly)) {
            val pastShareText = viewModel.getShareText()
            if (pastShareText.isBlank()) {
                Text(
                    text = stringResource(R.string.massas_empty_day),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                MassasWhatsAppShare(
                    shareText = pastShareText,
                    phone = state.phone,
                    onPhoneChange = viewModel::onPhoneChange,
                    whatsappLink = viewModel.getWhatsAppLink(),
                )
            }
            return@Column
        }
        // O filtro por trabalhador fica na seção do dia, acima da produção: governa as duas listas e,
        // dentro dos lançamentos individuais, parecia filtrar só aquela.
        // The sections read the unified day, not the local launches: a seat that only the tablet
        // recorded has a worker, boxes and a place here, and the filter has to offer him.
        val rows = state.unifiedRows
        val operators = remember(rows) { massasUnifiedOperators(rows) }
        val selectedKey = state.selectedOperatorKey
        val selectedProduct = state.selectedProductCode
        val products = remember(rows) { rows.distinctBy { it.productCode }.sortedBy { it.productName.lowercase() } }
        val displayedRows = state.displayedRows

        // 1. Chips de filtro por operador no topo
        if (operators.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    MassasFilterChip(
                        selected = selectedKey == null,
                        onClick = { viewModel.selectOperatorKey(null) },
                        label = stringResource(R.string.massas_all_workers),
                    )

                    operators.forEach { op ->
                        MassasFilterChip(
                            selected = selectedKey == op.key,
                            onClick = { viewModel.selectOperatorKey(op.key) },
                            label = op.name,
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    MassasFilterChip(
                        selected = selectedProduct == null,
                        onClick = { viewModel.selectProductCode(null) },
                        label = stringResource(R.string.massas_all_products),
                    )
                    products.forEach { product ->
                        MassasFilterChip(
                            selected = selectedProduct == product.productCode,
                            onClick = { viewModel.selectProductCode(product.productCode) },
                            label = product.productName,
                        )
                    }
                }

                // The subtotal follows both filters, like the table and summary.
                val worker = massasUnifiedOperators(displayedRows).firstOrNull { it.key == selectedKey }
                if (worker != null) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = stringResource(R.string.massas_worker_subtotal, worker.name),
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = "${worker.boxes} cx (${worker.units} un)",
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.ExtraBold),
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                }
            }
        }

        // PASO 3: Produção do Dia (tabela unificada: lançado aqui, no ERP e só no ERP).
        MassasUnifiedTable(
            state = state,
            onSend = viewModel::sendPendingLaunch,
            onVerify = viewModel::verifyLaunch,
            onImport = viewModel::importErpSeat,
            onCreateOperator = viewModel::createOperatorFromSeat,
            // El chip filtra la tabla del día, que es la única sección de producción que queda.
            rows = displayedRows,
            canEdit = viewModel::canEdit,
            onEdit = viewModel::startEdit,
            onDelete = { viewModel.promptDelete(it.id) },
            onLockedOverride = viewModel::requestLockedOverride,
        )

        // Lo que quedó en la cola se puede mandar sin cerrar la app, que es lo que hace el operario cuando
        // vuelve al Wi-Fi de la planta y ve la fila todavía pendiente.
        if (state.queuedLaunches > 0 && !state.isReadOnly) {
            OutlinedButton(
                onClick = viewModel::retryPendingLaunches,
                enabled = !state.isSubmitting,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(stringResource(R.string.massas_queue_retry, state.queuedLaunches))
            }
        }

        // PASO 5: Resumo Coletivo do Dia (segue o filtro de trabalhador e destaca os totais).
        // D4: con el día vacío no se dibuja -- la tabla ya dice el único vacío y esta tarjeta
        // repetía "ningún lanzamiento" debajo. Con filas y un filtro sin resultado sí se
        // dibuja, porque ahí el vacío es del filtro, no del día.
        if (rows.isNotEmpty()) Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = stringResource(R.string.massas_collective_summary),
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                    color = MaterialTheme.colorScheme.onSurface,
                )

                // Una sola redondeada por producto: las unidades de todas las filas se suman antes de contar
                // las cajas, y el resumen no puede decir más cajas que las que se cargaron.
                val visibleSummary = remember(displayedRows) { massasUnifiedSummary(displayedRows) }
                val collectiveProducts = visibleSummary.products
                val worker = visibleSummary.workers.firstOrNull { it.key == selectedKey }

                if (collectiveProducts.isEmpty()) {
                    Text(
                        text = stringResource(R.string.massas_no_launches_today),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    collectiveProducts.forEach { product ->
                        val workerNames = visibleSummary.workerNamesByProduct[product.code].orEmpty()

                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = product.name,
                                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Bold),
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                        Text(
                                            text = "${product.unitsPerBox} un/cx",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }

                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Box(
                                            modifier = Modifier
                                                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                                                .padding(horizontal = 10.dp, vertical = 4.dp),
                                        ) {
                                            Text(
                                                text = "${product.totalBoxes} cx",
                                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        Box(
                                            modifier = Modifier
                                                .background(MaterialTheme.colorScheme.primary, CircleShape)
                                                .padding(horizontal = 10.dp, vertical = 4.dp),
                                        ) {
                                            Text(
                                                text = "${product.totalUnits} un",
                                                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.ExtraBold),
                                                color = MaterialTheme.colorScheme.onPrimary,
                                            )
                                        }
                                    }
                                }

                                // El subtotal por trabajador y la nota del resumen dicen lo mismo en las dos
                                // pantallas, porque salen del mismo cálculo.
                                if (worker != null) {
                                    Text(
                                        text = stringResource(R.string.massas_worker_subtotal, worker.name) +
                                            " ${worker.boxes} cx (${worker.units} un)",
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                }

                                if (product.openBoxUnits > 0) {
                                    Text(
                                        text = stringResource(R.string.massas_open_box_compact, product.openBoxUnits),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.tertiary,
                                    )
                                }

                                if (workerNames.isNotEmpty()) {
                                    Text(
                                        text = workerNames.joinToString(", "),
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // PASO 6: Compartilhar no WhatsApp. La pieza vive en `MassasWhatsAppShare` y solo el histórico la
        // monta: el lanzamiento se queda con la grilla, la confirmación y la barra sticky.
        // D4: sin lanzamientos no hay texto que mandar y el bloque no se dibuja.
        val dayShareText = viewModel.getShareText()
        if (dayShareText.isNotBlank()) MassasWhatsAppShare(
            shareText = dayShareText,
            phone = state.phone,
            onPhoneChange = viewModel::onPhoneChange,
            whatsappLink = viewModel.getWhatsAppLink(),
        )
        }
    }

    // La barra de lanzar tampoco es del historial: ahí no se lanza nada.
    if (origin == MassasOrigin.LAUNCH) {
        val launchTotals = massasLaunchTotals(state.dayView, state.quantities)
        MassasLaunchBar(
            hasAnyQuantity = state.quantities.values.any { (it.toIntOrNull() ?: 0) > 0 },
            isSubmitting = state.isSubmitting,
            erpWaitSeconds = state.erpWaitSeconds,
            onCancelErpWait = viewModel::cancelErpWait,
            onClear = viewModel::clearQuantities,
            onLaunch = viewModel::requestLaunchConfirmation,
            aeroReady = state.aeroReady,
            onConfigureErp = onOpenIntegration,
            launchedBoxes = launchTotals.launchedBoxes,
            launchedUnits = launchTotals.launchedUnits,
            shipmentBoxes = launchTotals.shipmentBoxes,
            shipmentUnits = launchTotals.shipmentUnits,
        )
    }
    }

    // Modal de Ayuda Contextual
    if (state.showHelpDialog) {
        ModuleHelpDialog(
            title = stringResource(R.string.help_massas_title),
            subtitle = stringResource(R.string.massas_tagline),
            description = stringResource(R.string.help_massas_desc),
            sections = helpSections,
            onDismissRequest = { viewModel.toggleHelpDialog(false) },
        )
    }

    // Diálogo de Confirmación de Borrado
    if (state.deleteConfirmLaunchId != null) {
        AppAlertDialog(
            onDismissRequest = { viewModel.dismissDelete() },
            title = { Text(stringResource(R.string.massas_delete_confirm_title)) },
            text = { Text(stringResource(R.string.massas_delete_confirm_message)) },
            confirmButton = {
                Button(
                    onClick = { viewModel.deleteLaunch() },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                ) {
                    Text(stringResource(R.string.massas_delete_confirm_action), color = MaterialTheme.colorScheme.onError)
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissDelete() }) {
                    Text(stringResource(R.string.massas_cancel))
                }
            },
        )
    }

    if (state.lockedOverrideLaunchId != null) {
        var overrideReason by remember(state.lockedOverrideLaunchId) { mutableStateOf("") }
        var overrideBoxes by remember(state.lockedOverrideLaunchId) {
            mutableStateOf(state.lockedOverrideBoxes?.toString() ?: "")
        }
        AppAlertDialog(
            onDismissRequest = { viewModel.dismissLockedOverride() },
            title = { Text(stringResource(R.string.erp_locked_override_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.erp_locked_body))
                    Text(stringResource(R.string.erp_locked_override_body))
                    if (state.lockedOverrideBoxes != null) {
                        OutlinedTextField(
                            value = overrideBoxes,
                            onValueChange = { overrideBoxes = it.filter { c -> c.isDigit() } },
                            label = { Text(stringResource(R.string.massas_boxes_quantity)) },
                            modifier = Modifier.fillMaxWidth().testTag("massas-override-boxes"),
                        )
                    }
                    OutlinedTextField(
                        value = overrideReason,
                        onValueChange = { overrideReason = it },
                        label = { Text(stringResource(R.string.erp_locked_override_reason)) },
                        modifier = Modifier.fillMaxWidth().testTag("massas-override-reason"),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.confirmLockedOverride(overrideReason, overrideBoxes.toIntOrNull())
                    },
                    enabled = overrideReason.isNotBlank() && !state.isSubmitting,
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.testTag("massas-override-confirm"),
                ) {
                    Text(stringResource(R.string.erp_locked_override_confirm), color = MaterialTheme.colorScheme.onError)
                }
            },
            dismissButton = {
                Row {
                    if (state.lockedOverrideBoxes != null) {
                        TextButton(
                            onClick = { viewModel.confirmLockedOverride(overrideReason, delete = true) },
                            enabled = overrideReason.isNotBlank() && !state.isSubmitting,
                            modifier = Modifier.testTag("massas-override-delete"),
                        ) {
                            Text(
                                stringResource(R.string.massas_delete),
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                    }
                    TextButton(onClick = { viewModel.dismissLockedOverride() }) {
                        Text(stringResource(R.string.massas_cancel))
                    }
                }
            },
        )
    }

    // Diálogo Modal de Edição de Lançamento (Rediseño amplio con cálculo de unidades)
    if (state.editingLaunchId != null) {
        val launchId = state.editingLaunchId
        val editingLaunch = state.dayView?.launches?.find { it.id == launchId }
        val productName = editingLaunch?.productName ?: "Massa"
        val unitsPerBox = state.dayView?.products?.find { it.code == editingLaunch?.productCode }?.unitsPerBox
            ?: STANDARD_MASSAS.find { it.code == editingLaunch?.productCode }?.unitsPerBox
            ?: (if (editingLaunch != null && editingLaunch.boxes > 0) editingLaunch.units / editingLaunch.boxes else 10)
        val editedBoxes = state.editingBoxes.toIntOrNull() ?: 0
        val calculatedUnits = editedBoxes * unitsPerBox

        AppAlertDialog(
            onDismissRequest = { viewModel.cancelEdit() },
            title = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = stringResource(R.string.massas_edit_title),
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                    )
                    Text(
                        text = productName,
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            },
            text = {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedTextField(
                        value = state.editingBoxes,
                        onValueChange = { viewModel.onEditingBoxesChange(it) },
                        label = { Text(stringResource(R.string.massas_boxes_quantity)) },
                        placeholder = { Text("0") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth(),
                    )

                    if (calculatedUnits > 0) {
                        Text(
                            text = stringResource(R.string.massas_calculated_units_format, calculatedUnits, unitsPerBox),
                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Bold),
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = { viewModel.saveEdit() },
                    enabled = !state.isSubmitting && (state.editingBoxes.toIntOrNull() ?: 0) > 0,
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                ) {
                    Text(stringResource(R.string.massas_edit_save), fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { viewModel.cancelEdit() }) {
                    Text(stringResource(R.string.massas_cancel))
                }
            },
        )
    }

    // Diálogo de Confirmação Prévio ao Lançamento
    if (state.showConfirmLaunchDialog) {
        val totalBoxes = state.confirmItems.sumOf { it.boxes }
        val totalUnits = state.confirmItems.sumOf { it.units }

        AppAlertDialog(
            onDismissRequest = { viewModel.dismissConfirmLaunch() },
            title = {
                Text(
                    text = stringResource(R.string.massas_confirm_title),
                    fontWeight = FontWeight.Bold,
                )
            },
            text = {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.massas_confirm_subtitle),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.small)
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        state.confirmItems.forEach { item ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = item.productName ?: stringResource(R.string.massas_product_fallback, item.productCode),
                                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = "${item.boxes} cx (${item.units} un)",
                                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Bold),
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = stringResource(R.string.massas_total_to_launch),
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Bold),
                        )
                        Text(
                            text = "$totalBoxes cx ($totalUnits un)",
                            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.ExtraBold),
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = { viewModel.confirmLaunch() },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                ) {
                    Text(stringResource(R.string.massas_confirm_action), fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissConfirmLaunch() }) {
                    Text(stringResource(R.string.massas_cancel))
                }
            },
        )
    }

}

/**
 * Lo que una acción de la pantalla responde, en sus dos formas.
 *
 * El aviso en línea es para lo que acompaña a la pantalla -- una copia, un cierre --; lo que una acción de datos
 * devuelve -- importar un asiento, lanzar, sincronizar -- se dice en una ventana que el operario cierra, porque la
 * tabla debajo ya cambió y un cartel dentro de ella se lee como parte del estado que se está mirando. Tener las dos
 * formas en una pieza es lo que permite probar que una importación no deja aviso en línea: mientras vivían sueltas
 * en la pantalla, el test sólo podía mirar el ViewModel.
 */
@Composable
internal fun MassasActionResults(
    notice: UiText?,
    dialog: UiText?,
    dialogIsSuccess: Boolean,
    onClearNotice: () -> Unit,
    onDismissDialog: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (notice != null) {
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
            modifier = modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "✓ " + notice.resolve(),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = onClearNotice,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                ) {
                    Text(
                        text = stringResource(R.string.massas_close),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                }
            }
        }
    }

    if (dialog != null) {
        ActionResultDialog(
            message = dialog.resolve(),
            isSuccess = dialogIsSuccess,
            onDismiss = onDismissDialog,
        )
    }
}

/**
 * Filter chip matching Material 3 token roles with an outer >=48dp touch target and inner 32dp pill.
 */
@Composable
internal fun MassasLaunchRowActions(
    state: MassasRowState,
    launch: MassaIndividualLaunch?,
    canEdit: (MassaIndividualLaunch) -> Boolean,
    onEdit: (MassaIndividualLaunch) -> Unit,
    onDelete: (MassaIndividualLaunch) -> Unit,
    isAdmin: Boolean = false,
    onLockedOverride: (MassaIndividualLaunch) -> Unit = {},
) {
    // The order is the rule: a seat nobody launched here is read only, and a launch the plant already has is
    // settled -- offering the buttons for it would let one of the two records disagree with the other. `canEdit`
    // asks the ViewModel, which asks the same rows, so this branch is the belt to that braces.
    if (launch == null) {
        // La tableta lo registró y nadie acá lo lanzó: se lee, no se edita.
        // La tarjeta unificada de arriba tiene la acción que le corresponde.
        Text(
            text = stringResource(R.string.massas_erp_only_read_only),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    } else if (state == MassasRowState.RECONCILED) {
        // Conciliado: el asiento ya está en el ERP y la fila es de solo lectura
        // para todos, Administrador incluido (regla de Wilkin, 21/12/2026):
        // sin editar, sin excluir y sin desbloqueo.
        Text(
            text = stringResource(R.string.massas_state_reconciled),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.primary,
        )
    } else if (launch.erpDispatchState != null || launch.entLan != null) {
        // Incierto en el servidor: sin editar/excluir normal; solo el
        // desbloqueo administrativo explícito con motivo. Confirmado o
        // conciliado por unidad, o nacido de un asiento importado
        // (`entLan`): el asiento ya está en el ERP y el bloqueo es absoluto,
        // sin botón de desbloqueo para nadie.
        Text(
            text = stringResource(R.string.erp_locked_title),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.error,
        )
        if (isAdmin && launch.erpDispatchState == "uncertain") {
            // El desbloqueo vive en la rejilla de acciones de la fila, con el mismo dibujo que
            // Editar | Excluir — botón con contorno de 48 dp llenando su columna — y no como un
            // botón de texto suelto junto a la etiqueta de bloqueo: así queda alineado con el
            // resto de acciones de la tarjeta y ocupa la columna de cualquier otra acción.
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = { onLockedOverride(launch) },
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp)
                        .testTag("massas-override-${launch.id}"),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = MaterialTheme.colorScheme.error,
                    ),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                ) {
                    Text(
                        stringResource(R.string.erp_locked_override_short),
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        softWrap = false,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
            }
        }
    } else if (canEdit(launch)) {
        // Segunda fila de la rejilla de acciones de la fila: Editar | Excluir, cada uno en su columna de
        // igual ancho, compactos (48 dp, sin el relleno vertical de la pastilla suelta), para que la
        // tarjeta no crezca una fila por acción.
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedButton(
                onClick = { onEdit(launch) },
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                colors = ButtonDefaults.outlinedButtonColors(
                    contentColor = MaterialTheme.colorScheme.primary,
                ),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
            ) {
                Text(
                    stringResource(R.string.massas_edit),
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    softWrap = false,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            OutlinedButton(
                onClick = { onDelete(launch) },
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                colors = ButtonDefaults.outlinedButtonColors(
                    contentColor = MaterialTheme.colorScheme.error,
                ),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
            ) {
                Text(
                    stringResource(R.string.massas_delete),
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    softWrap = false,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun MassasFilterChip(
    selected: Boolean,
    onClick: () -> Unit,
    label: String,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = CircleShape,
            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
            contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            Row(
                modifier = Modifier
                    .heightIn(min = 32.dp)
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
                    ),
                    maxLines = 1,
                )
            }
        }
    }
}
