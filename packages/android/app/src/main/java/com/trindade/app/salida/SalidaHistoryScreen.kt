package com.trindade.app.salida

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.Image
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.sync.withPermit
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.res.painterResource
import androidx.compose.material3.Icon
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.ui.platform.testTag
import kotlinx.coroutines.launch
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import com.trindade.app.ui.resolve
import com.trindade.app.reports.SalidaReportCard
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import com.trindade.app.R
import com.trindade.app.massas.MassasDayHeader
import com.trindade.app.ui.historyQuickDays
import com.trindade.app.ui.components.HelpSection
import com.trindade.app.ui.components.ActionResultDialog
import com.trindade.app.ui.components.ModuleHelpDialog
import androidx.compose.runtime.setValue
import com.trindade.app.ui.components.HistoryHeader
import com.trindade.app.ui.components.AppAlertDialog

/**
 * El histórico de la baja: lo que este operario lanzó, por día.
 *
 * Muestra lo que hay en Trindade y su estado contra el ERP. No lee el espejo ni ofrece conciliar: ese trabajo es
 * del Relatório, que es donde el día se sincroniza. Cada tarjeta dice el estado en una palabra.
 */
/** Las etiquetas del mensaje del día, en el idioma de la app. */
@Composable
private fun salidaSummaryLabels(): SalidaSummaryLabels = SalidaSummaryLabels(
    title = stringResource(R.string.salida_day_share_title),
    movements = stringResource(R.string.salida_day_share_movements),
    blocks = mapOf(
        SalidaCatalog.BLOCK_EMBALAGENS to stringResource(R.string.salida_block_embalagens),
        SalidaCatalog.BLOCK_BOBINAS to stringResource(R.string.salida_block_bobinas),
        SalidaCatalog.BLOCK_MATERIA_PRIMA to stringResource(R.string.salida_block_materia_prima),
    ),
)

/**
 * El día sin movimientos: una frase y, sólo si es hoy, la puerta al lanzamiento.
 *
 * En el pasado no se lanza nada, así que ahí la frase va sola. Está aparte de la pantalla porque es lo único
 * que se puede probar sin levantar el ViewModel, y es justo la regla que se quiere fijar.
 */
/**
 * El día sin movimientos (D4): un solo estado vacío con su acción, sin bloque de
 * compartir. Antes se montaba también el WhatsApp con la previa vacía y el envío
 * apagado; sin movimientos no hay texto que mandar y el bloque solo era ruido.
 * Los parámetros de compartir se conservan en la firma para no tocar al llamador,
 * pero ya no se dibuja nada con ellos.
 */
@Composable
internal fun SalidaHistoryEmptyDay(
    isToday: Boolean,
    onLaunch: () -> Unit,
    shareText: String,
    phone: String,
    onPhoneChange: (String) -> Unit,
    walletLink: String?,
    onOpenWhatsApp: () -> Unit,
    modifier: Modifier = Modifier,
    photos: List<String> = emptyList(),
) {
    SalidaHistoryEmpty(isToday = isToday, onLaunch = onLaunch, modifier = modifier)
}

@Composable
internal fun SalidaHistoryEmpty(
    isToday: Boolean,
    onLaunch: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // Una tarjeta de estado vacío, no una frase suelta: icono en su círculo tonal, el título, la explicación y -- en
    // hoy -- la acción de lanzar, con el mismo alto que el resto de los botones.
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        modifier = modifier.fillMaxWidth().testTag("salida-history-empty"),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painter = painterResource(R.drawable.ic_truck),
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.size(22.dp),
                )
            }
            Text(
                text = stringResource(
                    if (isToday) R.string.salida_history_empty_today else R.string.salida_history_empty_past,
                ),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = stringResource(R.string.salida_history_empty_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (isToday) {
                Button(
                    onClick = onLaunch,
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp)
                        .testTag("salida-empty-cta"),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_package_minus),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.salida_history_launch), style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

/**
 * La etiqueta de un bloque para el filtro (D4): "Matéria-Prima", no la clave cruda
 * `materia-prima` en minúscula y sin acento que el filtro mostraba.
 */
@Composable
private fun salidaBlockLabel(block: String): String = when (block) {
    SalidaCatalog.BLOCK_EMBALAGENS -> stringResource(R.string.salida_block_embalagens)
    SalidaCatalog.BLOCK_BOBINAS -> stringResource(R.string.salida_block_bobinas)
    SalidaCatalog.BLOCK_MATERIA_PRIMA -> stringResource(R.string.salida_block_materia_prima)
    else -> block.replaceFirstChar { it.uppercase() }
}

private const val SALIDA_MAX_PHOTOS = 3

@Composable
fun SalidaHistoryScreen(
    viewModel: SalidaViewModel,
    /**
     * La cuenta que está mirando. Las fotos de un movimiento son de quien lo lanzó: las de otro operario -- o las
     * que vinieron del ERP -- se ven y no se tocan.
     */
    viewerUsername: String = "",
    /** El Administrador puede retirar el borrador de otro operario, como en Massas. */
    viewerIsAdmin: Boolean = false,
    onOpenWhatsApp: (String) -> Unit = {},
    /** La vuelta al lanzamiento desde el día vacío de hoy. */
    onLaunch: () -> Unit = {},
) {
    val state by viewModel.state.collectAsState()
    var showHelpDialog by remember { mutableStateOf(false) }
    // Al entrar y al volver a la app se relee el archivo: lo que la web creó mientras esta pantalla estaba en el
    // fondo tiene que aparecer sin reiniciar la app.
    LaunchedEffect(Unit) { viewModel.refreshHistoryFromServer() }
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) viewModel.refreshHistoryFromServer()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    // La foto se elige del carrete y se sube comprimida al movimiento que la pidió: la cámara del teléfono ya
    // deja el archivo en el carrete de la planta, así que una sola puerta alcanza para las dos.
    var pendingPhotoMovement by remember { mutableStateOf<Int?>(null) }
    val context = androidx.compose.ui.platform.LocalContext.current
    val salidaPhotoScope = androidx.compose.runtime.rememberCoroutineScope()
    // La captura directa es la puerta que la web ofrece con `capture="environment"`: el operario apunta al
    // producto y la foto entra al movimiento sin pasar por el carrete. El archivo se escribe en la caché y se
    // comparte por FileProvider, igual que en el detalle del Relatório.
    var pendingCapture by remember { mutableStateOf<java.io.File?>(null) }
    // Qué movimiento está eligiendo cómo agregar su foto: la cámara o el carrete.
    var addPhotoMovement by remember { mutableStateOf<Int?>(null) }
    val capturePhoto = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.TakePicture(),
    ) { saved ->
        val movementId = pendingPhotoMovement
        val file = pendingCapture
        pendingPhotoMovement = null
        pendingCapture = null
        // Una captura cancelada deja un archivo vacío: comprimirlo daría un error sobre la foto cuando lo que
        // pasó es que el operario cerró la cámara.
        if (!saved || movementId == null || file == null) return@rememberLauncherForActivityResult
        viewModel.attachPhotoFromPath(movementId, file.absolutePath)
    }
    val pickPhotos = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(3),
    ) { uris ->
        val movementId = pendingPhotoMovement
        pendingPhotoMovement = null
        if (movementId == null || uris.isEmpty()) return@rememberLauncherForActivityResult
        val movement = viewModel.state.value.history
            .flatMap { it.movements }
            .firstOrNull { it.id == movementId }
        if (movement == null) {
            viewModel.photoMovementUnavailable()
            return@rememberLauncherForActivityResult
        }
        if (movement.photos.size + uris.size > SALIDA_MAX_PHOTOS) {
            viewModel.photoLimitExceeded()
            return@rememberLauncherForActivityResult
        }
        uris.forEach { uri ->
            // La copia va en IO; el VM borra el archivo cuando termina de subirlo.
            salidaPhotoScope.launch {
                val path = com.trindade.app.reports.stagePickedPhoto(context, uri, prefix = "salida-")
                if (path != null) viewModel.attachPhotoFromPath(movementId, path)
            }
        }
    }

    // La segunda puerta del carrete, para el diálogo de agregar foto.
    fun chooseGallery(movementId: Int) {
        pendingPhotoMovement = movementId
        pickPhotos.launch(
            androidx.activity.result.PickVisualMediaRequest(
                androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly,
            ),
        )
    }

    val today = state.date
    val selected = state.historyDate ?: today
    val days = state.history
    val visibleDates = salidaHistoryVisibleDates(today, days.map { it.date }, state.historyAll)
    val summaryLabels = salidaSummaryLabels()
    val movements = days.firstOrNull { it.date == selected }?.movements.orEmpty()
    var block by remember { mutableStateOf<String?>(null) }
    val hasShareableData = salidaHasShareableData(movements.size, state.salidaDay?.operators.orEmpty())
    if (salidaHistoryShowsDayBody(selected, today)) {
        LaunchedEffect(selected) { viewModel.loadSalidaDay(selected) }
    }

    // Cada tarjeta es un item perezoso: al salir de pantalla se descarta junto con sus miniaturas.
    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("salida-history-list"),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item {
        // El mismo header que los demás históricos, sin contador: el número de días no es lo que el operario viene
        // a leer, y un contador arriba competía con el total del día que está adentro de cada tarjeta.
        HistoryHeader(
            title = stringResource(R.string.salida_history_title),
            onHelp = { showHelpDialog = true },
        )
        }
        item {
        SalidaHistoryChips(
            dates = visibleDates,
            selected = selected,
            today = today,
            all = state.historyAll,
            onSelect = viewModel::selectHistoryDate,
            onToggleAll = viewModel::toggleHistoryAll,
        )
        }

        if (salidaHistoryShowsDayBody(selected, today)) {
            item {
            // Hoy es el día que se consulta. Sin botón de sincronizar: lo que hay que reenviar sale con el
            // «Enviar ao ERP» de cada fila, y el espejo se lee al abrir el día.
            SalidaErpBlock(
                day = state.salidaDay,
                date = com.trindade.app.massas.brazilianDate(selected),
                showEmptyText = false,
            )
            }
        }

        if (!salidaHistoryShowsDayBody(selected, today)) {
            item {
            // Pasado: sólo el bloque de compartir, con el texto del servidor o la prévia vacía si ese día no tuvo
            // salidas. Sin tarjetas, sin fotos, sin filtros, sin pendientes y sin nota de solo lectura.
            SalidaWhatsAppShare(
                text = viewModel.dayShareText(summaryLabels),
                photos = days.firstOrNull { it.date == selected }?.movements.orEmpty()
                    .flatMap { movement -> movement.photos.mapNotNull { it.publicUrl ?: it.url } },
                phone = state.historyPhone,
                onPhoneChange = viewModel::onHistoryPhoneChange,
                walletLink = viewModel.historyWhatsAppLink(summaryLabels),
                onOpenWhatsApp = {
                    val sharedWithPhotos = viewModel.shareDayWithPhotos(summaryLabels)
                    if (!sharedWithPhotos) viewModel.historyWhatsAppLink(summaryLabels)?.let { onOpenWhatsApp(it) }
                },
            )
            }
        } else {

        // El día vacío es un solo estado vacío con su puerta al lanzamiento si es hoy (D4):
        // sin bloque de compartir, porque sin movimientos no hay texto que mandar.
        if (!hasShareableData) {
            item {
            SalidaHistoryEmptyDay(
                isToday = selected == today,
                onLaunch = onLaunch,
                shareText = viewModel.dayShareText(summaryLabels),
                phone = state.historyPhone,
                onPhoneChange = viewModel::onHistoryPhoneChange,
                walletLink = null,
                onOpenWhatsApp = {
                    viewModel.historyWhatsAppLink(summaryLabels)?.let { onOpenWhatsApp(it) }
                },
            )
            }
        } else {
        val blocks = movements.flatMap { movement -> movement.items.map { it.block.value } }.distinct().sorted()
        if (blocks.size > 1) {
            item {
            Column {
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = block == null,
                    onClick = { block = null },
                    label = { Text(stringResource(R.string.massas_filter_all)) },
                    modifier = Modifier.defaultMinSize(minHeight = 44.dp).testTag("salida-history-block-all"),
                )
                blocks.forEach { candidate ->
                    FilterChip(
                        selected = block == candidate,
                        onClick = { block = if (block == candidate) null else candidate },
                        label = { Text(salidaBlockLabel(candidate)) },
                        modifier = Modifier
                            .defaultMinSize(minHeight = 44.dp)
                            .testTag("salida-history-block-$candidate"),
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
            }
            }
        }

        // Sin total suelto encima de las tarjetas: cada tarjeta ya dice sus unidades y su total, y el número
        // grande arriba -- «13 un» -- se leía como el total del día sin decir de qué.
        val visibleMovements = movements.filter { movement -> block == null || movement.items.any { it.block.value == block } }
        items(visibleMovements, key = { it.id }) { movement ->
                SalidaMovementCard(
                    movement = movement,
                    loadPhoto = viewModel::photoBytes,
                    // Las fotos son del turno, no de la cuenta: cualquiera que esté en el depósito toma la evidencia
                    // de una baja de hoy, aunque la haya lanzado otro operario. El pasado sigue cerrado y el envío
                    // al ERP sigue reservado al dueño o a un Administrador.
                    onAddPhoto = if (selected == today && movement.photos.size < SALIDA_MAX_PHOTOS) {
                        { addPhotoMovement = movement.id }
                    } else {
                        null
                    },
                    onDeletePhoto = if (selected == today) {
                        viewModel::deletePhoto
                    } else {
                        null
                    },
                    onShare = {
                        // La hoja del sistema lleva el texto y las fotos de esta baja; sin hoja, el enlace de siempre.
                        if (!viewModel.shareMovementWithPhotos(movement, summaryLabels)) {
                            onOpenWhatsApp(viewModel.movementShareLink(movement, summaryLabels))
                        }
                    },
                    onVerify = if (selected == today && salidaNeedsVerifyBeforeResend(
                            movement,
                            verifiedMissing = movement.id in state.verifiedMissingMovementIds ||
                                (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !viewModel.isUncertain(movement)),
                            uncertain = viewModel.isUncertain(movement),
                        )
                    ) {
                        { viewModel.verifyMovement(movement) }
                    } else null,
                    verifying = state.verifyingMovementId == movement.id,
                    verifiedMissing = movement.id in state.verifiedMissingMovementIds || (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !viewModel.isUncertain(movement)),
                    uncertain = viewModel.isUncertain(movement),
                    onResend = if (selected == today && salidaOffersResend(
                            movement, viewerUsername, viewerIsAdmin,
                            isPending = viewModel.isPending(movement),
                            verifiedMissing = movement.id in state.verifiedMissingMovementIds ||
                                (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !viewModel.isUncertain(movement)),
                            uncertain = viewModel.isUncertain(movement),
                        )
                    ) {
                        { viewModel.resendPending(movement, viewerUsername, viewerIsAdmin) }
                    } else {
                        null
                    },
                    // Sin reenvío ofrecido por falta de verificación, la celda no queda vacía: el botón
                    // se enseña deshabilitado con su motivo, que es lo que esta marca dibuja en la tarjeta.
                    resendGated = selected == today && salidaResendGated(
                        movement, viewerUsername, viewerIsAdmin,
                        verifiedMissing = movement.id in state.verifiedMissingMovementIds ||
                            (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !viewModel.isUncertain(movement)),
                        uncertain = viewModel.isUncertain(movement),
                    ),
                    onDelete = if (salidaOffersDelete(movement, viewerUsername, viewerIsAdmin)) {
                        { viewModel.requestDeleteMovement(movement) }
                    } else {
                        null
                    },
                    onLockedOverrideDelete = if (viewerIsAdmin && salidaErpLocked(movement)) {
                        { viewModel.requestLockedDeleteOverride(movement, viewerIsAdmin) }
                    } else {
                        null
                    },
                )
        }
        }

        // El compartir es del día entero y vive donde el día se lee: con el mensaje armado desde la tabla
        // de abreviaturas, la prévia a la vista y una sola acción. El día vacío monta su propio bloque, con la
        // prévia vacía y el envío deshabilitado, junto al estado que lo explica.
        if (hasShareableData) {
            item {
            SalidaWhatsAppShare(
                text = viewModel.dayShareText(summaryLabels),
                // Las fotos del día acompañan al mensaje: la miniatura dice qué viaja con el texto.
                photos = movements.flatMap { movement -> movement.photos.mapNotNull { it.publicUrl ?: it.url } },
                phone = state.historyPhone,
                onPhoneChange = viewModel::onHistoryPhoneChange,
                walletLink = viewModel.historyWhatsAppLink(summaryLabels),
                onOpenWhatsApp = {
                    // El general del día va con sus fotos en la hoja del sistema; si no hay fotos -- o no hay con
                    // qué bajarlas -- se abre el chat de siempre.
                    val sharedWithPhotos = viewModel.shareDayWithPhotos(summaryLabels)
                    if (!sharedWithPhotos) viewModel.historyWhatsAppLink(summaryLabels)?.let { onOpenWhatsApp(it) }
                },
            )
            }
        }
        }
    }

    if (showHelpDialog) {
        ModuleHelpDialog(
            title = stringResource(R.string.help_salida_history_title),
            description = stringResource(R.string.help_salida_history_desc),
            sections = listOf(
                HelpSection(
                    title = stringResource(R.string.help_salida_history_section1_title),
                    description = stringResource(R.string.help_salida_history_section1_desc),
                ),
            ),
            onDismissRequest = { showHelpDialog = false },
        )
    }

    // Agregar una foto tiene dos puertas, como la web: la cámara para apuntar al producto y el carrete para una
    // foto que ya existe. La captura escribe en la caché y se comparte por FileProvider.
    addPhotoMovement?.let { movementId ->
        com.trindade.app.reports.PhotoSourceChooserDialog(
            title = stringResource(R.string.salida_photo_title),
            prompt = stringResource(R.string.salida_photo_add),
            cameraButtonTag = "salida-photo-camera",
            galleryButtonTag = "salida-photo-gallery",
            onTakePhoto = {
                addPhotoMovement = null
                // El día de planta del movimiento viaja en el nombre del archivo: es lo único que la poda puede
                // leer después de un cierre de la app, y lo que impide borrar la foto de un movimiento de hoy
                // por culpa del reloj del teléfono.
                val movementDay = runCatching { java.time.LocalDate.parse(selected) }
                    .getOrDefault(com.trindade.app.ui.saoPauloLocalDate())
                val file = salidaCaptureFile(context.cacheDir, movementDay)
                pendingCapture = file
                pendingPhotoMovement = movementId
                capturePhoto.launch(
                    androidx.core.content.FileProvider.getUriForFile(
                        context,
                        "${context.packageName}.fileprovider",
                        file,
                    ),
                )
            },
            onPickFromGallery = {
                addPhotoMovement = null
                chooseGallery(movementId)
            },
            onDismiss = { addPhotoMovement = null },
        )
    }

    // La confirmación del borrado: una acción que quita una baja se pregunta antes, y la frase dice qué se va.
    state.deleteCandidate?.let { movement ->
        AppAlertDialog(
            onDismissRequest = viewModel::cancelDeleteMovement,
            title = { Text(stringResource(R.string.salida_delete_confirm_title)) },
            text = {
                Text(
                    stringResource(
                        R.string.salida_delete_confirm_body,
                        com.trindade.app.massas.brazilianDate(movement.movementDate),
                        movement.totalUnits,
                    ),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = viewModel::confirmDeleteMovement,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp).testTag("salida-delete-confirm"),
                ) {
                    Text(stringResource(R.string.salida_delete), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = viewModel::cancelDeleteMovement,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp).testTag("salida-delete-cancel"),
                ) {
                    Text(stringResource(R.string.salida_cancel))
                }
            },
        )
    }

    state.lockedDeleteCandidate?.let { movement ->
        var overrideReason by remember(movement.id) { mutableStateOf("") }
        AppAlertDialog(
            onDismissRequest = viewModel::dismissLockedDelete,
            title = { Text(stringResource(R.string.erp_locked_override_title)) },
            text = {
                Column {
                    Text(stringResource(R.string.erp_locked_body))
                    Spacer(Modifier.height(8.dp))
                    Text(stringResource(R.string.erp_locked_override_body))
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = overrideReason,
                        onValueChange = { overrideReason = it },
                        label = { Text(stringResource(R.string.erp_locked_override_reason)) },
                        singleLine = false,
                        modifier = Modifier.fillMaxWidth().testTag("salida-delete-override-reason"),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.confirmLockedDeleteOverride(overrideReason, viewerIsAdmin) },
                    enabled = viewerIsAdmin && overrideReason.isNotBlank(),
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp).testTag("salida-delete-override-confirm"),
                ) {
                    Text(stringResource(R.string.erp_locked_override_confirm), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = viewModel::dismissLockedDelete,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                ) {
                    Text(stringResource(R.string.salida_cancel))
                }
            },
        )
    }

    // Lo que una acción o el espejo respondieron se lee en una ventana con Cerrar: la tabla de abajo ya cambió y un
    // cartel dentro de ella se lee como parte del estado que se está mirando.
    if (state.notice != null && state.erpError == null) {
        val notice = state.notice!!
        SalidaNoticeDialog(notice.localizedMessage?.resolve() ?: notice.message, notice.isError, viewModel::dismissNotice)
    }
    state.erpError?.let { erpError ->
        SalidaNoticeDialog(erpError.resolve(), true, viewModel::dismissErpError)
    }
}

/**
 * Las fechas que el histórico ofrece: hoy primero, después las cinco anteriores más recientes.
 *
 * Hoy entra siempre, aunque el servidor todavía no lo haya devuelto: es el día que el operario viene a mirar, y
 * una pantalla que abre sin él lo hace dudar de si lanzó algo. Con [all] la lista entera pasa a estar disponible
 * desde el chip, que es lo que el botón «Todas las fechas» hace.
 */
fun salidaHistoryVisibleDates(today: String, dates: List<String>, all: Boolean): List<String> =
    (listOf(today) + historyQuickDays(today, dates, all)).distinct()

/**
 * Si el movimiento es de la cuenta que está mirando.
 *
 * La comparación es por `username` y sin mayúsculas: es la identidad con la que el movimiento se firmó, y es la
 * misma que el servidor guarda como dueño. Un nombre vacío -- una sesión sin nombre, un invitado -- no es dueño de
 * nada, y entonces sólo lee.
 */
/**
 * Si la tarjeta ofrece Excluir.
 *
 * La regla es del servidor y esto sólo evita ofrecer lo que va a rechazar: el dueño o el Administrador, y el ERP
 * sin confirmar. Un movimiento `sent` o `partial` es un hecho de la empresa; el resto -- nulo, `failed` -- es un
 * borrador que se puede retirar.
 */
internal fun salidaErpLocked(movement: com.trindade.app.contract.models.SalidaCreateResponseMovement): Boolean {
    val status = movement.erp?.status?.value?.lowercase()
    val reconciliation = movement.reconciliation.status.value.lowercase()
    return status == "sent" || status == "partial" || reconciliation == "reconciled" || reconciliation == "partial"
}

internal fun salidaOffersDelete(
    movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
    viewerUsername: String,
    viewerIsAdmin: Boolean,
): Boolean {
    if (!viewerIsAdmin && !movement.owns(viewerUsername)) return false
    // Bloqueado por el ERP no se borra por el camino normal, ni siendo Administrador:
    // el override es una acción explícita aparte, con motivo.
    return !salidaErpLocked(movement)
}

/**
 * ¿Se le ofrece a esta cuenta reenviar el documento al ERP?
 *
 * Reenviar escribe en la empresa: la baja viaja a nombre del operario que la lanzó. Por eso la oferta es del
 * dueño del movimiento o de un administrador, y no de cualquiera que abra el histórico del día.
 */
internal fun salidaOffersResend(
    movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
    viewerUsername: String,
    viewerIsAdmin: Boolean,
    isPending: Boolean,
    verifiedMissing: Boolean = false,
    uncertain: Boolean = false,
): Boolean {
    if (!viewerIsAdmin && !movement.owns(viewerUsername)) return false
    val cardState = salidaCardState(movement.erp?.status?.value, movement.reconciliation.status.value)
    // D1: a failed send is never resent blind -- the ERP may hold it despite the failure verdict.
    // Verify first; only a proven absence (or an uncertain unit resolved as absent) offers the send.
    if (verifiedMissing) {
        return cardState == SalidaCardState.Unconfirmed || cardState == SalidaCardState.Failed || uncertain
    }
    if (uncertain || cardState == SalidaCardState.Failed) return false
    return isPending
}

/** Whether this card must verify in the ERP before any resend is offered (D1). */
internal fun salidaNeedsVerifyBeforeResend(
    movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
    verifiedMissing: Boolean,
    uncertain: Boolean,
): Boolean {
    if (verifiedMissing) return false
    val cardState = salidaCardState(movement.erp?.status?.value, movement.reconciliation.status.value)
    return uncertain || cardState == SalidaCardState.Unconfirmed || cardState == SalidaCardState.Failed
}

/**
 * ¿Esta tarjeta enseña «Reenviar» deshabilitado a la espera de la verificación?
 *
 * Es la otra mitad de [salidaOffersResend]: cuando el reenvío no se ofrece porque falta la lectura
 * completa del ERP, el botón no desaparece — queda en su celda, apagado y con el motivo debajo — para
 * que el operario vea qué acción lo libera, que es «Verificar no ERP», en la celda de al lado. La
 * audiencia es la misma del reenvío: el dueño del movimiento o un administrador.
 */
internal fun salidaResendGated(
    movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
    viewerUsername: String,
    viewerIsAdmin: Boolean,
    verifiedMissing: Boolean = false,
    uncertain: Boolean = false,
): Boolean {
    if (!viewerIsAdmin && !movement.owns(viewerUsername)) return false
    return salidaNeedsVerifyBeforeResend(movement, verifiedMissing, uncertain)
}

/** Last ERP attempt as plant time (America/Sao_Paulo); the raw value when it cannot be read. */
internal fun salidaLastAttemptLabel(sentAt: String): String =
    runCatching {
        java.time.Instant.parse(sentAt)
            .atZone(java.time.ZoneId.of("America/Sao_Paulo"))
            .format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm"))
    }.getOrElse { sentAt }

internal fun SalidaCreateResponseMovement.owns(viewerUsername: String): Boolean =
    viewerUsername.isNotBlank() && username.equals(viewerUsername, ignoreCase = true)

/** El tag con el que un test encuentra la sincronización del espejo en este histórico. */
const val SALIDA_HISTORY_ERP_DATE_TAG: String = "salida-history-erp-date"

/** El spinner del botón, para que un test distinga «sincronizando» de «no pasó nada». */
/**
 * Las salidas del ERP del día, con la acción que las trae. Sólo se dibuja en el día de hoy.
 *
 * Es el mismo bloque del Relatório (`SalidaReportCard`): la lectura es `reportsRepository.salidaDay` y el viaje es
 * `syncDay(..., includeExits = true)`, así que no hay una segunda forma de traerlas ni de nombrarlas. El botón no
 * escribe en Trindade: refresca el espejo y vuelve a leer, y su error -- sin credenciales, sin red, el ERP
 * rechazando -- se lee debajo, con la misma frase que el resto de la app.
 */
@Composable
internal fun SalidaErpBlock(
    day: com.trindade.app.contract.models.SalidaReportDayView?,
    modifier: Modifier = Modifier,
    /** La fecha del día elegido, como la escribe la planta: la línea «Data de Produção» del header. */
    date: String,
    /**
     * Si la tarjeta del ERP explica el día vacío. El histórico lo apaga: su propia tarjeta de estado vacío ya lo
     * dice, con la acción al lado.
     */
    showEmptyText: Boolean = true,
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // Sin acción: el bloque dice de qué día es lo que muestra el espejo. Reenviar es cosa de cada fila.
        Text(
            text = date,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.testTag(SALIDA_HISTORY_ERP_DATE_TAG),
        )
        SalidaReportCard(
            day = day,
            error = null,
            showEmptyText = showEmptyText,
            modifier = Modifier.testTag("salida-history-erp-block"),
        )
    }
}

/**
 * Si el día tiene algo que compartir: movimientos de Trindade o productos del ERP con unidades.
 *
 * Es la regla de la web, y la que decide si se dibuja la tarjeta del día vacío: un día con asientos del ERP a la
 * vista no está vacío, y su mensaje se arma con las dos fuentes.
 */
internal fun salidaHasShareableData(
    movements: Int,
    erpOperators: List<com.trindade.app.contract.models.SalidaReportDayViewOperatorsInner>,
): Boolean = movements > 0 || erpOperators.any { operator -> operator.products.any { it.units > 0 } }

/**
 * Si esta fecha muestra el día completo o sólo el bloque de WhatsApp.
 *
 * Hoy es el día que se lee y se opera, así que conserva producción, filtros, tarjetas, fotos y pendientes. Una
 * fecha pasada es el registro de lo que se lanzó: debajo de los chips queda únicamente el mensaje del servidor con
 * su acción, y nada más -- ni tarjetas, ni fotos, ni filtros, ni la nota de solo lectura.
 */
internal fun salidaHistoryShowsDayBody(selected: String, today: String): Boolean = selected == today

/**
 * Las fechas del histórico: hoy, las cinco anteriores y la puerta a todas.
 *
 * La pantalla abría en una lista corrida de días sin decir cuál se estaba mirando. Hoy va primero aunque el
 * servidor todavía no lo haya devuelto, porque es el día que el operario viene a ver; las demás fechas son lo
 * que ya pasó, y se muestran como referencia.
 */
@Composable
internal fun SalidaHistoryChips(
    dates: List<String>,
    selected: String,
    today: String,
    all: Boolean,
    onSelect: (String) -> Unit,
    onToggleAll: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        dates.forEach { date ->
            FilterChip(
                selected = date == selected,
                onClick = { onSelect(date) },
                label = { Text(if (date == today) stringResource(R.string.massas_history_today) else com.trindade.app.massas.brazilianDate(date)) },
                modifier = Modifier
                    .defaultMinSize(minHeight = 44.dp)
                    .testTag(if (date == today) "salida-history-today" else "salida-history-chip-$date"),
            )
        }
        FilterChip(
            selected = all,
            onClick = onToggleAll,
            label = { Text(stringResource(if (all) R.string.massas_history_recent_dates else R.string.massas_history_all_dates)) },
            modifier = Modifier
                .defaultMinSize(minHeight = 44.dp)
                .testTag("salida-history-all"),
        )
    }
}

@Composable
private fun statusLabel(movement: com.trindade.app.contract.models.SalidaCreateResponseMovement): String =
    when (salidaCardState(movement.erp?.status?.value, movement.reconciliation.status.value)) {
        SalidaCardState.Reconciled -> stringResource(R.string.salida_status_reconciled)
        SalidaCardState.Unconfirmed -> stringResource(R.string.salida_status_unconfirmed)
        SalidaCardState.Partial -> stringResource(R.string.salida_status_partial)
        SalidaCardState.Failed -> stringResource(R.string.salida_status_failed)
        SalidaCardState.Pending -> stringResource(R.string.salida_status_pending)
    }

/**
 * El estado que la tarjeta muestra, derivado de las dos fuentes del día.
 *
 * La reconciliación es la que manda: un asiento del ERP es el documento que concilia la baja. Sin asiento, un envío
 * es sólo un intento del teléfono, y por eso "Enviado ao ERP" queda reservado a lo confirmado: el intento se lee
 * como `Unconfirmed`. Es el mismo orden de verdad que la web (`salidaPrimaryStatus`).
 */
internal enum class SalidaCardState { Reconciled, Unconfirmed, Partial, Failed, Pending }

internal fun salidaCardState(erpStatus: String?, reconciliationStatus: String?): SalidaCardState {
    val reconciliation = reconciliationStatus?.lowercase()
    val erp = erpStatus?.lowercase()
    return when {
        reconciliation == "reconciled" -> SalidaCardState.Reconciled
        erp == "sent" -> SalidaCardState.Unconfirmed
        erp == "partial" || reconciliation == "partial" -> SalidaCardState.Partial
        // D1: failed is its own sentence, not "Pendente" -- the attempt happened and its reason matters.
        erp == "failed" -> SalidaCardState.Failed
        else -> SalidaCardState.Pending
    }
}

/** Una acción de la grilla de la tarjeta: su etiqueta, su tag, si es destructiva y si nace apagada. */
private data class SalidaCardAction(
    val testTag: String,
    val label: String,
    val onClick: () -> Unit,
    val destructive: Boolean = false,
    /** Apagada pero visible: la acción existe y su motivo va en [caption], no es una ausencia. */
    val enabled: Boolean = true,
    /** El motivo corto bajo el botón cuando nace apagado a la espera de otra acción. */
    val caption: String? = null,
)

/**
 * La celda de la grilla: el botón llenando su columna y, cuando la acción nace apagada, su motivo
 * debajo en la misma celda. Un solo dibujo para todas las acciones de la tarjeta — las del ERP y las
 * demás — para que ninguna fila invente su propio ancho ni su propio estilo.
 */
@Composable
private fun SalidaGridCell(action: SalidaCardAction, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        OutlinedButton(
            onClick = action.onClick,
            enabled = action.enabled,
            // El primario del tema es el rojo de la marca: usarlo acá pintaba de rojo las acciones. Sólo
            // la destructiva es roja; las demás van en el tono neutro de la superficie, como los botones
            // de las tarjetas de Masas.
            colors = ButtonDefaults.outlinedButtonColors(
                contentColor = salidaActionContentColor(
                    destructive = action.destructive,
                    colors = MaterialTheme.colorScheme,
                ),
            ),
            contentPadding = PaddingValues(horizontal = 8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 48.dp)
                .testTag(action.testTag),
        ) {
            Text(
                text = action.label,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
            )
        }
        action.caption?.let { caption ->
            Text(
                text = caption,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag(action.testTag + "-hint"),
            )
        }
    }
}

/** Decodifica solo una versión muestreada: nunca reserva primero la imagen a resolución completa. */
internal fun decodeSalidaThumbnail(bytes: ByteArray): android.graphics.Bitmap? {
    if (bytes.isEmpty() || bytes.size > 5 * 1024 * 1024) return null
    return try {
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val longest = maxOf(bounds.outWidth, bounds.outHeight).toLong()
        var sample = 1
        while ((longest + sample - 1) / sample > 128L) sample *= 2
        val options = android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
        val decoded = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
        val decodedLongest = maxOf(decoded.width, decoded.height)
        if (decodedLongest <= 128) return decoded
        val width = maxOf(1, (decoded.width.toLong() * 128 / decodedLongest).toInt())
        val height = maxOf(1, (decoded.height.toLong() * 128 / decodedLongest).toInt())
        try {
            android.graphics.Bitmap.createScaledBitmap(decoded, width, height, true)
        } finally {
            decoded.recycle()
        }
    } catch (_: RuntimeException) {
        null
    }
}

@Composable
private fun SalidaPhotoThumbnail(
    photoId: Int,
    position: Int,
    loadPhoto: (suspend (Int) -> ByteArray?)?,
) {
    var loading by remember(photoId) { mutableStateOf(true) }
    var bitmap by remember(photoId) { mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null) }
    LaunchedEffect(photoId) {
        var decoded: android.graphics.Bitmap? = null
        try {
            withContext(Dispatchers.IO) {
                val bytes = loadPhoto?.invoke(photoId)
                if (bytes != null) {
                    salidaThumbnailSemaphore.withPermit { decoded = decodeSalidaThumbnail(bytes) }
                }
            }
            bitmap = decoded?.asImageBitmap()
            loading = false
            // Mantener el bitmap solo mientras este item perezoso permanezca compuesto.
            awaitCancellation()
        } finally {
            bitmap = null
            decoded?.recycle()
        }
    }
    val image = bitmap
    when {
        image != null -> Image(
            bitmap = image,
            contentDescription = stringResource(R.string.salida_photo_number, position),
            contentScale = androidx.compose.ui.layout.ContentScale.Crop,
            modifier = Modifier.size(56.dp).padding(end = 8.dp),
        )
        loading -> CircularProgressIndicator(modifier = Modifier.size(32.dp).padding(end = 8.dp), strokeWidth = 2.dp)
        else -> Text(
            stringResource(R.string.salida_photo_unavailable),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(end = 8.dp),
        )
    }
}

@Composable
internal fun SalidaMovementCard(
    movement: SalidaCreateResponseMovement,
    onAddPhoto: (() -> Unit)? = null,
    onDeletePhoto: ((Int) -> Unit)? = null,
    onShare: (() -> Unit)? = null,
    onResend: (() -> Unit)? = null,
    onVerify: (() -> Unit)? = null,
    verifying: Boolean = false,
    verifiedMissing: Boolean = false,
    uncertain: Boolean = false,
    /**
     * El reenvío existe pero espera la verificación: la celda de «Reenviar» se dibuja deshabilitada,
     * con el motivo debajo, en vez de no dibujarse. Sin esta marca la tarjeta no recibe botón alguno,
     * que es lo que los días cerrados y las cuentas sin derecho siguen viendo.
     */
    resendGated: Boolean = false,
    /**
     * Retirar el borrador. La pantalla lo ofrece sólo cuando el servidor lo va a aceptar -- el propio operario o el
     * Administrador, y el ERP sin confirmar --; el servidor decide igual.
     */
    onDelete: (() -> Unit)? = null,
    onLockedOverrideDelete: (() -> Unit)? = null,
    loadPhoto: (suspend (Int) -> ByteArray?)? = null,
) {
    // La misma ficha que el histórico de Masas: superficie tonal, esquinas del tema, 16 dp por dentro y la
    // jerarquía fecha/operador/estado arriba, productos en el medio, total al pie. No es una caja blanca con
    // renglones: es la tarjeta de producto de la app.
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp).testTag("salida-movement-${movement.id}"),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = com.trindade.app.massas.brazilianDate(movement.movementDate) +
                            " · " + movement.createdAt.substringAfter('T').take(5),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = movement.displayName?.takeIf { it.isNotBlank() } ?: movement.username.uppercase(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                ) {
                    Text(
                        text = statusLabel(movement),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }
            movement.items.forEach { item ->
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(item.productName, style = MaterialTheme.typography.bodySmall)
                    Text(
                        stringResource(R.string.salida_units_format, item.quantity),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            Spacer(Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(
                    stringResource(R.string.salida_total),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    stringResource(R.string.salida_units_format, movement.totalUnits),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                )
            }

            // Las fotos son la evidencia de la baja: viven en la tarjeta del movimiento, no en el día.
            if (movement.photos.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    text = stringResource(R.string.salida_photos_count, movement.photos.size),
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.testTag("salida-photos-${movement.id}"),
                )
                movement.photos.forEachIndexed { index, photo ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SalidaPhotoThumbnail(photo.id, index + 1, loadPhoto)
                        Text(
                            text = photo.filePath.substringAfterLast('/'),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            modifier = Modifier.weight(1f).padding(end = 8.dp),
                        )
                        // Sin `onDeletePhoto` la foto se muestra y no se toca: es lo que un día cerrado permite.
                        // Con su caja, como las acciones de la grilla de abajo: un texto pelado al lado de la
                        // foto no se leía como algo que se puede apretar.
                        onDeletePhoto?.let { delete ->
                            OutlinedButton(
                                onClick = { delete(photo.id) },
                                colors = ButtonDefaults.outlinedButtonColors(
                                    contentColor = salidaActionContentColor(
                                        destructive = true,
                                        colors = MaterialTheme.colorScheme,
                                    ),
                                ),
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            ) {
                                Text(
                                    stringResource(R.string.salida_photo_delete),
                                    style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }

            // D1: failed/partial carries its reason and last attempt on the card, in one readable
            // panel -- before, a failed movement read only "Pendente" beside a blind resend button.
            val erpAttempt = movement.erp?.takeIf {
                (it.status.value == "failed" || it.status.value == "partial") &&
                    movement.reconciliation.status.value.lowercase() != "reconciled"
            }
            if (erpAttempt != null && !uncertain) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer,
                    shape = MaterialTheme.shapes.medium,
                    modifier = Modifier.fillMaxWidth().testTag("salida-failed-panel-${movement.id}"),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            stringResource(
                                if (erpAttempt.status.value == "partial") {
                                    R.string.salida_partial_title
                                } else {
                                    R.string.salida_failed_title
                                },
                            ),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        Text(
                            erpAttempt.message?.takeIf { it.isNotBlank() }
                                ?.let { stringResource(R.string.salida_failed_reason, it) }
                                ?: stringResource(R.string.salida_failed_no_reason),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        Text(
                            stringResource(
                                R.string.salida_last_attempt,
                                salidaLastAttemptLabel(erpAttempt.sentAt),
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        if (erpAttempt.status.value == "failed" && !verifiedMissing) {
                            Text(
                                stringResource(R.string.salida_failed_verify_hint),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                        }
                    }
                }
            }
            if (uncertain) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer,
                    shape = MaterialTheme.shapes.medium,
                    modifier = Modifier.fillMaxWidth().testTag("salida-uncertain-panel-${movement.id}"),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            stringResource(R.string.salida_uncertain_title),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        Text(
                            stringResource(R.string.salida_uncertain_body),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                    }
                }
            } else if (verifiedMissing && onResend != null) {
                Surface(
                    color = MaterialTheme.colorScheme.primaryContainer,
                    shape = MaterialTheme.shapes.medium,
                    modifier = Modifier.fillMaxWidth().testTag("salida-verified-absent-${movement.id}"),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            stringResource(R.string.salida_verified_absent_title),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                        Text(
                            stringResource(R.string.salida_verified_absent_body),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                }
            }
            // Las acciones secundarias de la tarjeta, en filas de dos columnas iguales bajo la fila del
            // ERP (que se dibuja con ellas en la misma grilla, más abajo): foto | compartilhar y
            // excluir | desbloqueo. Cada botón mide lo mismo: 48 dp y la misma tipografía.
            val actionRows = listOf(
                listOfNotNull(
                    onAddPhoto?.let { photo ->
                        SalidaCardAction(
                            testTag = "salida-photo-picker",
                            label = stringResource(R.string.salida_photo_add),
                            onClick = photo,
                        )
                    },
                    onShare?.let { share ->
                        SalidaCardAction(
                            testTag = "salida-share-${movement.id}",
                            label = stringResource(R.string.salida_share),
                            onClick = share,
                        )
                    },
                ),
                listOfNotNull(
                    onDelete?.let { delete ->
                        SalidaCardAction(
                            testTag = "salida-delete-${movement.id}",
                            label = stringResource(R.string.salida_delete),
                            onClick = delete,
                            destructive = true,
                        )
                    },
                    onLockedOverrideDelete?.let { override ->
                        SalidaCardAction(
                            testTag = "salida-delete-override-${movement.id}",
                            label = stringResource(R.string.erp_locked_override_title),
                            onClick = override,
                            destructive = true,
                        )
                    },
                ),
            ).filter { it.isNotEmpty() }

            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // La fila del ERP abre la grilla, con el patrón de la tabla de Masas: dos columnas de
                // igual ancho, cada botón llenando su celda y el mismo dibujo para todas las acciones de
                // la tarjeta. Antes «Verificar» y «Reenviar» eran dos botones llenos a ancho completo
                // apilados sobre esta grilla — dos lenguajes en una tarjeta — y el conjunto se leía
                // desalineado. Las columnas son fijas: Verificar a la izquierda y Reenviar a la derecha,
                // cada una en su columna aunque la otra falte. Y «Reenviar» ya no desaparece cuando
                // espera la verificación: su celda lo muestra deshabilitado, con el motivo debajo, hasta
                // que la lectura completa pruebe la ausencia.
                if (onVerify != null || onResend != null || resendGated) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        if (onVerify != null) {
                            SalidaGridCell(
                                action = SalidaCardAction(
                                    testTag = "salida-verify-${movement.id}",
                                    label = stringResource(if (verifying) R.string.erp_verifying else R.string.erp_verify),
                                    onClick = onVerify,
                                    enabled = !verifying,
                                ),
                                modifier = Modifier.weight(1f),
                            )
                        } else {
                            Spacer(Modifier.weight(1f))
                        }
                        when {
                            onResend != null -> SalidaGridCell(
                                action = SalidaCardAction(
                                    testTag = "salida-resend-${movement.id}",
                                    label = stringResource(if (verifiedMissing) R.string.salida_send_erp else R.string.salida_resend),
                                    onClick = onResend,
                                ),
                                modifier = Modifier.weight(1f),
                            )
                            resendGated -> SalidaGridCell(
                                action = SalidaCardAction(
                                    testTag = "salida-resend-${movement.id}",
                                    label = stringResource(R.string.salida_resend),
                                    onClick = {},
                                    enabled = false,
                                    caption = stringResource(R.string.salida_resend_blocked_hint),
                                ),
                                modifier = Modifier.weight(1f),
                            )
                            else -> Spacer(Modifier.weight(1f))
                        }
                    }
                }
                actionRows.forEach { row ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        row.forEach { action ->
                            SalidaGridCell(action = action, modifier = Modifier.weight(1f))
                        }
                        // Una fila con un solo botón conserva el medio ancho de la grilla: el par no se estira
                        // cuando falta la otra acción (un día de solo lectura, por ejemplo).
                        if (row.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }

    
}

/** El resultado de una acción del histórico, en la ventana que el resto de la app usa. */
@Composable
internal fun SalidaNoticeDialog(
    message: String,
    isError: Boolean,
    onDismiss: () -> Unit,
    title: String? = null,
) {
    ActionResultDialog(
        message = if (title.isNullOrBlank()) message else "$title\n\n$message",
        isSuccess = !isError,
        onDismiss = onDismiss,
    )
}

/**
 * El color del texto de una acción de la tarjeta.
 *
 * El rojo es del error y de nada más: el color primario de la app también es rojo, así que una acción normal no
 * puede tomarlo. Las tres acciones normales usan `onSurface`; Excluir, `error`.
 */
internal fun salidaActionContentColor(
    destructive: Boolean,
    colors: androidx.compose.material3.ColorScheme,
): androidx.compose.ui.graphics.Color = if (destructive) colors.error else colors.onSurface
