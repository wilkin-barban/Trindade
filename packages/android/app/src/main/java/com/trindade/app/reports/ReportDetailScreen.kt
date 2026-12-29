package com.trindade.app.reports

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.trindade.app.R
import com.trindade.app.ui.components.ActionResultDialog
import com.trindade.app.ui.components.AdminDestructiveButton
import com.trindade.app.ui.components.AdminPrimaryButton
import com.trindade.app.ui.components.NavigationActionButton
import com.trindade.app.ui.components.ShareCard
import com.trindade.app.ui.components.ShareCardMode
import com.trindade.app.ui.resolve
import com.trindade.app.ui.displayDate
import java.io.File

/**
 * One report: its contents, its photos and its WhatsApp text.
 *
 * Stateless like the other screens, with one exception: the capture flow owns a `File` between
 * launching the camera and receiving its answer, and that is screen state by nature -- the ViewModel
 * never sees the camera, only the path it produced.
 *
 * The export text is rendered by the server and displayed verbatim. It is fetched rather than composed
 * because the text is the product's output, and a second implementation here would be a second thing
 * to keep in agreement with the first.
 */
@Composable
fun ReportDetailScreen(
    state: ReportDetailViewModel.UiState,
    onAddPhoto: (String) -> Unit,
    onDeletePhoto: (Int) -> Unit,
    onLoadExport: () -> Unit,
    onShareExport: () -> Unit,
    onEdit: () -> Unit,
    onBack: () -> Unit,
    onSyncErp: () -> Unit = {},
    onDismissMessage: () -> Unit = {},
    onCopyExport: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var copiedDialog by remember { mutableStateOf(false) }
    val openPhotoSource = rememberDualPhotoPicker(
        title = stringResource(R.string.report_photo_chooser_title),
        prompt = stringResource(R.string.salida_photo_add),
        maxGalleryItems = 1,
        onCameraCaptured = { onAddPhoto(it.path) },
        onGalleryPicked = { uris ->
            uris.firstOrNull()?.let { uri ->
                // La copia ya no corre en el hilo principal: se lanza en un scope y el archivo se borra después.
                scope.launch {
                    val staged = stagePickedPhoto(context, uri, prefix = "report-detail-")
                    try {
                        staged?.let(onAddPhoto)
                    } finally {
                        staged?.let { runCatching { java.io.File(it).delete() } }
                    }
                }
            }
        },
    )

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // A way out that is visible rather than left to the system back gesture, which is not
        // discoverable on a device the operator may be holding in one hand with gloves on. The edit
        // action sits beside it because the two are the same kind of thing: a way to leave this screen
        // for the one that does something with the report rather than shows it.
        item {
            Row(
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                NavigationActionButton(
                    onClick = onBack,
                    text = stringResource(R.string.report_back),
                )
                // Drawn only when the server says the report may be edited, and the two flags behind
                // that answer -- `readOnly` and `canEdit` -- are the server's, read rather than
                // recomputed: which day, which creator and therefore whether an edit would be accepted
                // is the backend's rule, and a client that derived the window would be a second
                // implementation of it -- with the phone's clock and timezone as its inputs. The
                // predicate is `ReportResponseReport.isReadOnly()`, in `ReportWindow.kt`, and it is
                // shared with the screen this action opens, so the two cannot disagree: the edit
                // surface asks the same function rather than holding its own copy of the expression,
                // and a report this action offers is therefore never one that surface draws with no
                // save at all (D6). One predicate also closes the contradictory answer the server can
                // legitimately send -- `canEdit = true` beside `readOnly = true` -- where the explicit
                // refusal wins. The comparison is against `false` rather than against the truth of
                // `canEdit` for the reason the predicate fails closed: a report whose flags never
                // arrived is not an affirmative answer, and an absent answer must not offer an edit.
                if (state.report?.isReadOnly() == false) {
                    NavigationActionButton(
                        onClick = onEdit,
                        text = stringResource(R.string.report_edit),
                    )
                }
            }
        }

        state.report?.let { report ->
            item {
                Text(
                    text = "${report.turno.value} • ${displayDate(report.reportDate)}",
                    style = MaterialTheme.typography.titleLarge,
                )
                Text(text = report.user.displayName, style = MaterialTheme.typography.bodyMedium)
                HorizontalDivider()
            }

            items(report.items) { item ->
                Text(
                    text = if (item.checked) "✓ ${item.taskName}" else "— ${item.taskName}",
                    style = MaterialTheme.typography.bodyLarge,
                )
            }

            items(report.temperatures) { reading ->
                Text(
                    text = "${reading.location}: ${reading.value}",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }

        // Right under the temperatures, the unified ERP movements card (massas and receipts).
        item {
            ErpMovementsCard(
                massasDay = state.massasDay,
                receipts = state.receipts,
                isSyncing = state.isSyncingErp,
                onSync = onSyncErp,
            )
        }

        // El bloque de salidas del día, junto al de movimientos del ERP y antes de las fotos.
        item {
            SalidaReportCard(day = state.salidaDay, error = null)
        }

        item {
            HorizontalDivider()
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.report_photos, state.photos.size, MAX_PHOTOS),
                    style = MaterialTheme.typography.titleMedium,
                )
            }
        }

        items(state.photos) { photo ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
            ) {
                Text(
                    text = photo.filePath.substringAfterLast('/'),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f).padding(end = 8.dp),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                AdminDestructiveButton(
                    onClick = { onDeletePhoto(photo.id) },
                    text = stringResource(R.string.report_photo_remove),
                )
            }
        }

        item {
            OutlinedButton(
                onClick = openPhotoSource,
                enabled = state.canAddPhoto,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                if (state.uploadingPhoto) {
                    Row(
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text(stringResource(R.string.report_photo_add), style = MaterialTheme.typography.labelLarge)
                    }
                } else {
                    Text(stringResource(R.string.report_photo_add), style = MaterialTheme.typography.labelLarge)
                }
            }
        }

        item {
            Spacer(Modifier.height(4.dp))
            AdminPrimaryButton(
                onClick = onLoadExport,
                text = stringResource(R.string.export_load),
                enabled = !state.loadingExport,
                loading = state.loadingExport,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        state.exportText?.let { text ->
            item {
                // Un Column explícito: dentro de `item`, el contenido se compone en el ámbito del item de
                // la lista, y varios hijos ahí no se apilan solos. Sin esto, el orden y la separación de
                // los tres elementos dependen de cómo la lista mida varios hijos, que no es algo que esta
                // pantalla deba dar por sentado.
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = text, style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(8.dp))
                AdminPrimaryButton(
                    onClick = {
                        clipboard.setText(AnnotatedString(text))
                        if (onCopyExport != null) onCopyExport() else copiedDialog = true
                    },
                    text = stringResource(R.string.export_copy),
                    modifier = Modifier.fillMaxWidth(),
                )
                // The report's own text, which is what the export is for: the operator sends the report as
                // the server rendered it, and the chooser is where they pick who receives it.
                AdminPrimaryButton(
                    onClick = onShareExport,
                    text = stringResource(R.string.export_share_text),
                    modifier = Modifier.fillMaxWidth(),
                )
                }
            }
        }
    }

    if (copiedDialog) {
        ActionResultDialog(
            message = stringResource(R.string.share_note_copied),
            isSuccess = true,
            onDismiss = { copiedDialog = false },
        )
    } else {
        state.message?.let { msg ->
            ActionResultDialog(
                message = msg.resolve(),
                isSuccess = !state.messageIsError,
                onDismiss = onDismissMessage,
            )
        }
    }
}

/**
 * A file the camera writes into, in the app cache so a failed upload leaves nothing behind.
 *
 * The name carries a timestamp because the camera app may be handed several in a session and a fixed
 * name would have the second capture overwrite the first.
 */
internal fun newCaptureFile(context: Context): File {
    val directory = File(context.cacheDir, "captures").apply { mkdirs() }
    return File(directory, "photo_${System.currentTimeMillis()}.jpg")
}

/** The five the server accepts, mirrored so the add action can be withheld instead of refused. */
private const val MAX_PHOTOS = 5

/**
 * Whether a report's share card offers Editar.
 *
 * Dos hechos, como en la web: el informe que se acaba de guardar se puede corregir siempre -- es el que el
 * operario está mirando después de guardarlo -- y uno abierto desde el historial sólo si es el día de hoy y el
 * servidor todavía responde `canEdit`. El pasado no se edita: es el registro de lo que la planta hizo, y una
 * tarjeta que ofreciera corregirlo prometería un guardado que el servidor va a rechazar.
 */
internal fun reportShareAllowsEdit(
    mode: ShareCardMode,
    canEdit: Boolean,
    reportDate: String?,
    today: String,
): Boolean = when (mode) {
    ShareCardMode.SAVED -> true
    ShareCardMode.SHARE, ShareCardMode.FROM_HISTORY -> canEdit && reportDate == today
}

@Composable
fun ReportDetailRoute(
    reportId: Int,
    mode: ShareCardMode? = null,
    onEdit: () -> Unit,
    onBack: () -> Unit,
    providedViewModel: ReportDetailViewModel? = null,
) {
    val viewModel: ReportDetailViewModel = providedViewModel ?: hiltViewModel(key = com.trindade.app.ui.LocalSessionKey.current + "-report-detail")
    val state by viewModel.state.collectAsState()

    // The day this report is about keeps moving while the report sits open or parked: the ERP is read by other
    // hands and other phones, and the card would otherwise be a photograph of the moment it first opened. The
    // resume is the event that says "look again" -- one read per arrival, on the lifecycle and never on a timer --
    // and the date it asks for is the report's own, which is why the view model reads it from the report.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) viewModel.onScreenResumed()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Forced, and keyed on the id: this route is drawn again every time the operator arrives at a
    // report, including on the way back from the edit screen, and the instance it talks to is scoped to
    // the activity's store rather than to this composition. A load that trusted the retained value
    // would show the report as it was before the save, which is the one thing that must not happen after
    // a write this app itself sent. See [ReportDetailViewModel.load] for why the read is forced here and
    // why the early return it overrides exists at all.
    androidx.compose.runtime.LaunchedEffect(reportId) {
        viewModel.load(reportId, force = true)
        viewModel.loadExport()
    }

    if (mode != null) {
        // La fecha del día, en el orden que la planta la lee: la web no muestra ISO en ninguna cabecera.
        val title = state.report?.let { "${it.turno.value} • ${com.trindade.app.massas.brazilianDate(it.reportDate)}" }
            ?: "Relatório #$reportId"
        val subtitle = state.report?.user?.displayName
        ShareCard(
            title = title,
            subtitle = subtitle,
            text = state.exportText,
            loading = state.loadingExport || (state.loading && state.exportText == null),
            error = state.message,
            mode = mode,
            onShare = viewModel::shareExport,
            onPdf = viewModel::sharePdf,
            // El informe que se acaba de guardar se corrige; el que se abre desde el historial, sólo hoy y si
            // el servidor todavía lo permite. El pasado es el registro de lo que la planta hizo.
            onEdit = if (
                reportShareAllowsEdit(
                    mode = mode,
                    canEdit = state.report?.canEdit == true,
                    reportDate = state.report?.reportDate,
                    today = com.trindade.app.loading.saoPauloToday(),
                )
            ) {
                onEdit
            } else {
                null
            },
            onClose = onBack,
            modifier = Modifier.fillMaxSize().padding(16.dp),
            // Las mismas fotos del reporte: la miniatura dice qué viaja con el texto.
            photos = state.photos.mapNotNull { it.publicUrl ?: it.url },
        )
    } else {
        ReportDetailScreen(
            state = state,
            onAddPhoto = viewModel::attachPhoto,
            onDeletePhoto = viewModel::deletePhoto,
            onLoadExport = viewModel::loadExport,
            onShareExport = viewModel::shareExport,
            onEdit = onEdit,
            onBack = onBack,
            onSyncErp = viewModel::syncErp,
            onDismissMessage = viewModel::dismissMessage,
            onCopyExport = viewModel::notifyExportCopied,
        )
    }
}
