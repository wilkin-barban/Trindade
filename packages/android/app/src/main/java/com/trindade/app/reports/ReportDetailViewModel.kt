package com.trindade.app.reports

import com.trindade.app.network.runCatchingCancellable

import com.trindade.app.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.aero.AeroDispatcher
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroSyncOutcome
import com.trindade.app.contract.models.MassasReportDayView
import com.trindade.app.contract.models.ReportReceipts
import com.trindade.app.massas.MassasDaySource
import com.trindade.app.massas.MassasLaunchViewModel
import com.trindade.app.contract.models.PhotosResponsePhotosInner
import com.trindade.app.contract.models.ReportResponseReport
import com.trindade.app.export.NoOpPdfGenerator
import com.trindade.app.export.NoOpShareManager
import com.trindade.app.export.PdfGenerator
import com.trindade.app.export.ShareManager
import com.trindade.app.ui.UiText
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * One report: what it contains, its photos, and its WhatsApp text.
 *
 * The report is loaded once and the photos separately, because the photos change while the report
 * does not: attaching and deleting reload only the list, so a slow photo upload never blanks the
 * contents behind it.
 *
 * The export text is fetched on demand rather than with the rest. It is the one thing on this screen
 * the server computes by formatting, and a report missing a temperature makes it fail; fetching it
 * with the load would turn a missing reading into a screen that does not open at all.
 */
@HiltViewModel
class ReportDetailViewModel @Inject constructor(
    private val repository: ReportsRepository,
    private val compressor: PhotoCompressor,
    // The platform seam for sharing, injected rather than reached for: the screen offers the action and
    // the default is the no-op the tests get, so a view model built without one shares nothing.
    private val shareManager: ShareManager = NoOpShareManager,
    private val pdfGenerator: PdfGenerator = NoOpPdfGenerator,
    // Optional on purpose: without a source the card simply does not draw, which is what a test that is
    // only about the report's own answers asks for.
    private val massasRepository: MassasDaySource? = null,
    private val aeroDispatcher: AeroDispatcher? = null,
    private val aeroSettingsStore: AeroSettingsPort? = null,
    // Las fotos del reporte, para que viajen con el texto: sin esta costura no se bajan y el mensaje sale solo.
    private val photoFiles: ReportPhotoFiles? = null,
) : ViewModel() {

    data class UiState(
        val reportId: Int = 0,
        val loading: Boolean = true,
        val report: ReportResponseReport? = null,
        val photos: List<PhotosResponsePhotosInner> = emptyList(),
        val uploadingPhoto: Boolean = false,
        val exportText: String? = null,
        val loadingExport: Boolean = false,
        val exportingPdf: Boolean = false,
        val message: UiText? = null,
        val messageIsError: Boolean = true,
        /** The day the massas card draws, read from the report's own endpoint. */
        val massasDay: MassasReportDayView? = null,
        /** The incoming supplies registered in the ERP for this date. */
        val receipts: ReportReceipts? = null,
        val salidaDay: com.trindade.app.contract.models.SalidaReportDayView? = null,
        /** Whether an ERP sync via bridge is currently in progress. */
        val isSyncingErp: Boolean = false,
    ) {
        /**
         * Cinco es el límite del servidor, y la acción se esconde en vez de dejar que la rechacen.
         *
         * Las fotos son del turno: cualquier cuenta con sesión documenta un reporte de hoy, lo haya escrito o no.
         * El día del reporte es el único límite -- la evidencia de ayer ya se leyó -- así que la cámara no se
         * ofrece donde el servidor va a contestar 409.
         */
        val canAddPhoto: Boolean
            get() = !uploadingPhoto &&
                photos.size < MAX_PHOTOS &&
                report?.reportDate == com.trindade.app.loading.saoPauloToday()
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    /**
     * Reads the report, or answers from what this instance already holds -- unless [force] says not to.
     *
     * The early return is an optimisation for repeated calls within one arrival, and [force] exists to
     * say so rather than to add a feature. This view model is scoped to the activity's store, so it
     * outlives the composition that draws the report and survives a trip through the edit surface: the
     * `ReportResponseReport` it is holding is then the one that screen has just changed, and serving it
     * again would show the operator the values from before their own save -- the exact failure a reload
     * after a write exists to prevent. The report is not this screen's to cache in the first place: the
     * server owns the window and the values, so the arrival is the only moment either can be trusted,
     * which is what the route asks for by forcing the read there.
     *
     * The default keeps every existing caller -- and every test written against the old signature -- on
     * the behaviour it had, and it is the right default for a caller that only wants the report drawn
     * once.
     */
    fun load(reportId: Int, force: Boolean = false) {
        if (!force && state.value.reportId == reportId && state.value.report != null) return
        // El texto de export pertenece al reporte que se leyó: dejarlo vivo permitía copiar el informe anterior
        // con los botones del nuevo, que es peor que no tener texto todavía.
        _state.update {
            it.copy(reportId = reportId, loading = true, message = null, messageIsError = true, exportText = null)
        }

        viewModelScope.launch {
            val report = repository.report(reportId)
            _state.update { current ->
                current.copy(
                    loading = false,
                    report = report,
                    message = if (report == null) NOT_FOUND else null,
                    messageIsError = true,
                )
            }
            refreshPhotos(reportId)
            refreshMassas(report)
            refreshReceipts(report)
            refreshSalidaDay(report)
        }
    }

    /**
     * The screen came back into view.
     *
     * The card is about the day the report belongs to, and that day's mirror keeps moving: the ERP is read by
     * other hands, from other phones, while this report sits open or parked. Re-reading on the way in is what
     * keeps the card from being a photograph of the moment the screen first opened, and the date it asks for is
     * the report's own rather than the device's today, because a report of the 30th is not about the 4th.
     */
    fun onScreenResumed() {
        // No report, no date: the card follows the report's own day, so before it arrives there is nothing to ask
        // for and `saopauloToday()` would be a second, wrong answer to a question this screen never asks.
        val report = state.value.report ?: return
        refreshMassas(report)
        refreshReceipts(report)
    }

    /**
     * Reads the day's massas for this report.
     *
     * A report has a date, and the card is about that date's production, not about this report's own answers:
     * the two are related by the day, which is why the card is permanent and why a day with nothing recorded
     * still draws.
     */
    private fun refreshMassas(report: ReportResponseReport?) {
        // The source is optional, so the absence is checked here rather than at every call site.
        val source = massasRepository ?: return
        val date = report?.reportDate?.takeIf { it.isNotBlank() } ?: return
        viewModelScope.launch {
            val day = source.reportDay(date)
            // A refresh that answered nothing must not erase what the operator is reading: an unreachable ERP
            // would otherwise turn this report into "nothing was launched today", which is a sentence about the
            // plant and not about the network. At load the state holds null anyway, so opening is unaffected.
            if (day != null) _state.update { it.copy(massasDay = day) }
        }
    }

    private fun refreshSalidaDay(report: ReportResponseReport?) {
        val date = report?.reportDate?.takeIf { it.isNotBlank() } ?: return
        viewModelScope.launch {
            val day = repository.salidaDay(date)
            // A refresh that answered nothing does not erase the block the operator is reading.
            if (day != null) _state.update { it.copy(salidaDay = day) }
        }
    }

    private fun refreshReceipts(report: ReportResponseReport?) {
        val date = report?.reportDate?.takeIf { it.isNotBlank() } ?: return
        viewModelScope.launch {
            val receipts = repository.receipts(date)
            // Same rule as the massas half: a refresh that answered nothing must not erase what the operator is
            // reading. At load the state holds null anyway, so this changes nothing about opening the screen.
            if (receipts != null) _state.update { it.copy(receipts = receipts) }
        }
    }

    /**
     * Reads the plant's day from the ERP via bridge and updates both massas and receipts (S6, S7).
     */
    fun syncErp() {
        val currentReport = state.value.report
        if (currentReport == null) {
            // Antes era un `return` mudo: el operario pulsaba y no pasaba nada.
            _state.update { it.copy(message = com.trindade.app.ui.UiText.of(R.string.erp_sync_report_loading), messageIsError = true) }
            return
        }
        val date = currentReport.reportDate.takeIf { it.isNotBlank() }
        if (date == null) {
            _state.update { it.copy(message = com.trindade.app.ui.UiText.of(R.string.erp_sync_report_loading), messageIsError = true) }
            return
        }
        if (state.value.isSyncingErp) {
            _state.update { it.copy(message = com.trindade.app.ui.UiText.of(R.string.erp_sync_in_progress), messageIsError = false) }
            return
        }
        val dispatcher = aeroDispatcher
        val store = aeroSettingsStore
        if (dispatcher == null || store == null) {
            _state.update { it.copy(message = UiText.of(R.string.report_erp_not_configured), messageIsError = true) }
            return
        }

        viewModelScope.launch {
            val settings = store.load()
            if (!settings.ready) {
                _state.update { it.copy(message = UiText.of(R.string.report_erp_not_configured), messageIsError = true) }
                return@launch
            }
            _state.update { it.copy(isSyncingErp = true, message = null, messageIsError = true) }
            // El bloque de salidas del reporte necesita los dos lados del día: ENTSAI null, no E.
            when (val outcome = dispatcher.syncDay(settings, date, includeExits = true)) {
                is AeroSyncOutcome.Synced -> {
                    store.markSynced(date, MassasLaunchViewModel.nowLabel())
                    val massas = massasRepository?.reportDay(date)
                    val recs = repository.receipts(date)
                    val export = repository.exportText(currentReport.id)
                    // El bloque de salidas se refresca con la misma lectura, no con la próxima visita.
                    val salidaDay = runCatchingCancellable { repository.salidaDay(date) }.getOrNull()
                    _state.update {
                        it.copy(
                            isSyncingErp = false,
                            massasDay = massas,
                            receipts = recs,
                            exportText = export ?: it.exportText,
                            salidaDay = salidaDay ?: it.salidaDay,
                            message = UiText.of(R.string.report_erp_sync_success),
                            messageIsError = false,
                        )
                    }
                }
                is AeroSyncOutcome.Failed -> {
                    // The same sentence the table shows for the same problem: one vocabulary, one copy.
                    _state.update {
                        it.copy(isSyncingErp = false, message = outcome.failure.describe(), messageIsError = true)
                    }
                }
            }
        }
    }

    fun refreshPhotos(reportId: Int = state.value.reportId) {
        viewModelScope.launch {
            val photos = repository.photos(reportId)
            if (photos != null) _state.update { it.copy(photos = photos) }
        }
    }

    fun dismissMessage() {
        _state.update { it.copy(message = null, messageIsError = true) }
    }

    fun notifyExportCopied() {
        _state.update { it.copy(message = UiText.of(R.string.share_note_copied), messageIsError = false) }
    }

    /**
     * Compresses the captured photo and sends it.
     *
     * Compression happens here rather than in the screen so the failure that matters is visible: a
     * photo that cannot be read is reported as such, instead of uploading the original and letting the
     * server answer 413 for a limit the client could have respected.
     */
    fun attachPhoto(path: String) {
        if (state.value.uploadingPhoto) return
        _state.update { it.copy(uploadingPhoto = true, message = null, messageIsError = true) }

        viewModelScope.launch {
            val reportId = state.value.reportId
            val bytes = compressor.compressToJpeg(path)

            if (bytes == null) {
                _state.update { it.copy(uploadingPhoto = false, message = UNREADABLE_PHOTO, messageIsError = true) }
                return@launch
            }

            when (val result = repository.attachPhoto(reportId, bytes)) {
                is PhotoAttachResult.Saved -> {
                    _state.update { it.copy(uploadingPhoto = false) }
                    refreshPhotos(reportId)
                }
                is PhotoAttachResult.Refused ->
                    _state.update { it.copy(uploadingPhoto = false, message = attachRefusal(result.statusCode), messageIsError = true) }
                PhotoAttachResult.Unreachable ->
                    _state.update { it.copy(uploadingPhoto = false, message = UNREACHABLE, messageIsError = true) }
            }
        }
    }

    fun deletePhoto(photoId: Int) {
        viewModelScope.launch {
            when (repository.deletePhoto(photoId)) {
                PhotoDeleteResult.Deleted -> refreshPhotos()
                is PhotoDeleteResult.Refused ->
                    _state.update { it.copy(message = deleteRefusal(it), messageIsError = true) }
                PhotoDeleteResult.Unreachable -> _state.update { it.copy(message = UNREACHABLE, messageIsError = true) }
            }
        }
    }

    /** Fetches the server-rendered WhatsApp text. Never assembled here. */
    fun loadExport() {
        if (state.value.loadingExport) return
        _state.update { it.copy(loadingExport = true, message = null, messageIsError = true) }

        viewModelScope.launch {
            // The server decides what a complete report contains; the app asks once and shows it.
            val text = repository.exportText(id = state.value.reportId)
            _state.update {
                it.copy(
                    loadingExport = false,
                    exportText = text,
                    message = if (text == null) INCOMPLETE_REPORT else null,
                    messageIsError = true,
                )
            }
        }
    }


    /**
     * Shares the report's own server-rendered text.
     *
     * Offered beside that text rather than before it: a share fired with nothing loaded would put an empty
     * message in front of the operator and call it the report.
     */
    /**
     * Comparte el texto del servidor tal cual, con las fotos del reporte cuando se pueden bajar.
     *
     * Es el mismo camino de la web: el mensaje es el del servidor y las fotos viajan como archivos en la hoja
     * nativa. Una foto que falla no retiene el texto: si no queda ninguna, se comparte el texto solo.
     */
    fun shareExport() {
        if (state.value.exportText == null) return
        val reportId = state.value.reportId ?: return
        val candidates = state.value.photos.map { photoCandidateUrls(it.publicUrl, it.url) }.filter { it.isNotEmpty() }
        viewModelScope.launch {
            val caption = repository.exportCaption(reportId)
            if (caption == null) {
                _state.update { it.copy(message = GENERIC, messageIsError = true) }
                return@launch
            }
            val files = if (candidates.isEmpty() || photoFiles == null) emptyList() else try {
                photoFiles.downloadWithFallbacks(candidates)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                emptyList()
            }
            if (files.isEmpty()) {
                _state.update { it.copy(message = UiText.of(R.string.report_share_photo_not_attached), messageIsError = false) }
                shareManager.shareText(caption)
            } else {
                shareManager.shareTextWithPhotos(caption, files)
            }
        }
    }

    /**
     * Generates a PDF named relatorio-<id>.pdf in cache exports and launches the platform chooser.
     */
    fun sharePdf() {
        val text = state.value.exportText ?: return
        if (state.value.exportingPdf) return
        _state.update { it.copy(exportingPdf = true, message = null, messageIsError = true) }
        viewModelScope.launch {
            try {
                val file = pdfGenerator.generate(text, "relatorio-${state.value.reportId}.pdf")
                shareManager.sharePdf(file)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                _state.update { it.copy(message = GENERIC, messageIsError = true) }
            } finally {
                _state.update { it.copy(exportingPdf = false) }
            }
        }
    }

    private fun deleteRefusal(state: UiState): UiText =
        if (state.report?.canEdit == false) OUTSIDE_EDIT_WINDOW else GENERIC

    private fun attachRefusal(statusCode: Int): UiText = when (statusCode) {
        413 -> PHOTO_TOO_LARGE
        415 -> PHOTO_NOT_IMAGE
        409 -> UiText.of(R.string.report_error_photo_limit, MAX_PHOTOS)
        403 -> OUTSIDE_EDIT_WINDOW
        else -> GENERIC
    }

    private companion object {
        const val MAX_PHOTOS = 5
        val NOT_FOUND = UiText.of(R.string.report_error_not_found)
        val UNREADABLE_PHOTO = UiText.of(R.string.report_error_unreadable_photo)
        val OUTSIDE_EDIT_WINDOW = UiText.of(R.string.report_error_outside_window)
        val INCOMPLETE_REPORT = UiText.of(R.string.report_error_incomplete)
        val UNREACHABLE = UiText.of(R.string.report_error_offline)
        val GENERIC = UiText.of(R.string.report_error_generic)
        val PHOTO_TOO_LARGE = UiText.of(R.string.report_error_photo_too_large)
        val PHOTO_NOT_IMAGE = UiText.of(R.string.report_error_photo_type)
    }
}
