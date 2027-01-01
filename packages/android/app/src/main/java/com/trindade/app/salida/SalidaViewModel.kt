package com.trindade.app.salida

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaHistoryResponseDaysInner
import dagger.hilt.android.lifecycle.HiltViewModel
import java.io.File
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.trindade.app.network.ErpLockOverride
import com.trindade.app.network.runCatchingCancellable

/** El estado de la pantalla de baja. */
data class SalidaUiState(
    val date: String = "",
    val products: List<SalidaCatalog.Product> = SalidaCatalog.products,
    val quantities: Map<String, String> = emptyMap(),
    val activeBlocks: Set<String> = SalidaCatalog.blocks.toSet(),
    val confirmOpen: Boolean = false,
    val submitting: Boolean = false,
    /** Segundos de espera al ERP; null cuando no hay viaje en curso. */
    val erpWaitSeconds: Int? = null,
    /** True mientras el aviso visible sea el de una baja recién registrada. */
    val launchJustStored: Boolean = false,
    val notice: SalidaNotice? = null,
    val day: List<SalidaCreateResponseMovement> = emptyList(),
    /** Los días del histórico, del más nuevo al más viejo, como los manda el servidor. */
    val history: List<SalidaHistoryResponseDaysInner> = emptyList(),
    /** La fecha elegida en el histórico; null es «hoy», que es donde la pantalla abre. */
    val historyDate: String? = null,
    /** Si el histórico muestra todas las fechas en vez de hoy más las cinco anteriores. */
    val historyAll: Boolean = false,
    /** El teléfono al que se manda el día; se recuerda mientras la pantalla vive. */
    val historyPhone: String = "",
    val loading: Boolean = true,
    /**
     * Las salidas que el ERP registró para el día elegido, como las muestra el Relatório: espejo más lanzamientos
     * locales, con el operario y su marca de `erpOnly`. Se lee del servidor; esta pantalla no lanza nada.
     */
    val salidaDay: com.trindade.app.contract.models.SalidaReportDayView? = null,
    /** Lo que dijo el ERP o la falta de credenciales, para leerlo debajo del botón. */
    val erpError: com.trindade.app.ui.UiText? = null,
    val verifyingMovementId: Int? = null,
    val verifiedMissingMovementIds: Set<Int> = emptySet(),
    /** La hora de la última lectura del espejo para el día elegido, como la muestra el archivo de Masas. */
    val lastSyncedAt: String? = null,
    /** El movimiento que espera la confirmación de borrado, o null cuando no hay nada que confirmar. */
    val deleteCandidate: SalidaCreateResponseMovement? = null,
    /** Si la cuenta puede retirar el borrador: el servidor lo vuelve a decidir, esto sólo evita ofrecer lo negado. */
    val canDeleteMovements: Boolean = false,
    /**
     * Si el acceso al ERP está configurado en este aparato.
     *
     * Sin él, la barra apaga su botón y dice el motivo: antes la baja se registraba igual y el «falta el acceso»
     * llegaba después del hecho. Se relee al volver a la pantalla, porque la senha se puede cargar en la tarjeta
     * de integración sin cerrar la app.
     */
    val erpConfigured: Boolean = true,
    /** Progreso del despacho multi-viaje en curso; null sin viaje. */
    val tripProgress: SalidaTripProgress? = null,
    /** Borrado bloqueado por el ERP a la espera de override admin con motivo. */
    val lockedDeleteCandidate: SalidaCreateResponseMovement? = null,
) {
    /** Lo que la baja va a mandar: sólo los productos de los bloques activos, con una cantidad válida. */
    val selection: SalidaSelection
        get() = SalidaSelection(
            products
                .filter { it.block in activeBlocks }
                .mapNotNull { product ->
                    val quantity = SalidaCatalog.quantity(quantities[product.code].orEmpty())
                    if (quantity > 0) SalidaLine(product.code, quantity) else null
                },
        )

    val hasShareableData: Boolean get() = day.isNotEmpty()
}

/** Un aviso para el operario: lo que pasó, sin códigos. */
data class SalidaNotice(
    val message: String,
    val isError: Boolean,
    val localizedMessage: com.trindade.app.ui.UiText? = null,
)

/**
 * La baja, como la entiende la pantalla.
 *
 * La selección se deriva del estado -- cantidades, bloques activos y catálogo -- en vez de guardarse aparte: dos
 * fuentes para lo mismo es cómo la barra de abajo termina diciendo un total que el envío no manda.
 */
@HiltViewModel
class SalidaViewModel @Inject constructor(
    private val repository: SalidaRepository,
    // El bloque de salidas del día vive en el Relatório, y su lectura y su sync son los mismos de esta pantalla.
    private val reportsRepository: com.trindade.app.reports.ReportsRepository? = null,
    private val aeroDispatcher: com.trindade.app.aero.AeroDispatcher? = null,
    private val aeroSettingsStore: com.trindade.app.aero.AeroSettingsPort? = null,
    // La tabla aprobada del WhatsApp viaja con el mensaje: un share con nombres completos sería otro mensaje.
    private val abbreviationsSource: com.trindade.app.massas.WhatsappAbbreviationsSource? = null,
    // La compresión es la misma del Relatório: una foto de cámara no viaja a tamaño completo por la red de planta.
    private val compressor: com.trindade.app.reports.PhotoCompressor? = null,
    // El share general lleva las fotos: la hoja del sistema puede adjuntarlas, y la web ya lo hace. Sin esta
    // costura no se bajan y el mensaje sale solo, como antes.
    private val shareManager: com.trindade.app.export.ShareManager? = null,
    private val photoFiles: com.trindade.app.reports.ReportPhotoFiles? = null,
) : ViewModel() {

    private val _state = MutableStateFlow(SalidaUiState(date = saoPauloDate()))
    val state: StateFlow<SalidaUiState> = _state.asStateFlow()

    /** El día de planta de la última poda: la app puede quedar abierta cuando el día cambia. */
    private var captureCachePrunedDay: LocalDate? = null

    init {
        refresh()
    }

    /**
     * Poda la caché de capturas, una vez por día de planta, al abrir la baja.
     *
     * La carpeta la entrega la pantalla -- este ViewModel no tiene `Context` -- y la decisión no vive acá: acá sólo
     * se ejecuta la lista que la función pura ya resolvió. Corre antes de que la pantalla liste los movimientos,
     * así que nunca borra una foto que una tarjeta esté mostrando.
     */
    fun pruneCaptureCache(
        cacheDir: File,
        today: LocalDate = com.trindade.app.ui.saoPauloLocalDate(),
    ) {
        if (captureCachePrunedDay == today) return
        captureCachePrunedDay = today
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                runCatching { salidaPruneCaptures(salidaCapturesDirectory(cacheDir), today) }
            }
        }
    }

    fun refresh() {
        viewModelScope.launch {
            _state.value = _state.value.copy(loading = true)
            // El catálogo es la primera lectura de la pantalla y era la única sin guarda: con el backend caído
            // la excepción subía por `viewModelScope` y cerraba la app, no la pantalla.
            val products = runCatchingCancellable { repository.catalog() }.getOrElse { _state.value.products }
            val day = runCatchingCancellable { repository.day(_state.value.date) }.getOrDefault(_state.value.day)
            val history = runCatchingCancellable { repository.history() }.getOrDefault(_state.value.history)
            _state.value = _state.value.copy(
                products = products,
                day = day,
                history = history,
                loading = false,
                erpConfigured = aeroSettingsStore?.load()?.ready ?: _state.value.erpConfigured,
            )
        }
    }

    fun setQuantity(code: String, raw: String) {
        // Sólo dígitos: el campo acepta lo que el operario escribe y esta es la puerta que lo hace una cantidad.
        val digits = raw.filter { it.isDigit() }.take(4)
        _state.value = _state.value.copy(
            quantities = _state.value.quantities + (code to digits),
            notice = null,
        )
    }

    fun toggleBlock(block: String) {
        val active = _state.value.activeBlocks
        _state.value = _state.value.copy(
            activeBlocks = if (block in active) active - block else active + block,
            notice = null,
        )
    }

    /** La credencial puede cambiar en la tarjeta de integración sin cerrar la app: al volver, se relee. */
    fun refreshErpConfigured() {
        viewModelScope.launch {
            val ready = aeroSettingsStore?.load()?.ready ?: return@launch
            if (ready != _state.value.erpConfigured) {
                _state.value = _state.value.copy(erpConfigured = ready)
            }
        }
    }

    /** Abrir la confirmación es el primer paso; nada sale hasta que el operario confirma. */
    fun requestLaunch() {
        if (_state.value.submitting) return
        // La barra ya apaga el botón sin la integración; esta guarda es el cinturón para cualquier otro camino
        // que abra la confirmación, y contesta con el motivo en vez de registrar la baja a ciegas.
        if (!_state.value.erpConfigured) {
            _state.value = _state.value.copy(
                notice = SalidaNotice(
                    "",
                    isError = true,
                    localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_launch_needs_configuration),
                ),
            )
            return
        }
        val selection = _state.value.selection
        if (selection.isEmpty) {
            _state.value = _state.value.copy(
                notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_launch_empty)),
            )
            return
        }
        _state.value = _state.value.copy(confirmOpen = true, notice = null)
    }

    fun dismissConfirmation() {
        _state.value = _state.value.copy(confirmOpen = false)
    }

    /** El viaje al ERP en curso, para poder abandonarlo sin perder la baja. */
    private var erpTripJob: Job? = null

    fun cancelErpWait() {
        erpTripJob?.cancel()
    }

    /** Confirmar: primero Trindade, después el ERP. Guarda síncrona anti doble toque. */
    fun confirmLaunch(username: String?) {
        if (_state.value.submitting) return
        val selection = _state.value.selection
        if (selection.isEmpty) return
        _state.value = _state.value.copy(confirmOpen = false, submitting = true, notice = null, tripProgress = null)
        val job = viewModelScope.launch {
            var cancelled = false
            try {
                val created = repository.create(selection)
                val movement = created.getOrNull()
                if (movement == null) {
                    _state.value = _state.value.copy(
                        notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_launch_failed)),
                    )
                    return@launch
                }
                _state.value = _state.value.copy(
                    notice = SalidaNotice("", isError = false, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_launch_stored_sending)),
                    erpWaitSeconds = 0,
                    launchJustStored = true,
                )
                val clock = launch {
                    com.trindade.app.aero.erpProgressSeconds().collect { seconds ->
                        if (_state.value.submitting) _state.value = _state.value.copy(erpWaitSeconds = seconds)
                    }
                }
                try {
                    when (
                        val trip = com.trindade.app.aero.withErpTimeout(
                            com.trindade.app.aero.erpBatchTimeoutMs(selection.lines.size),
                        ) {
                            repository.sendToErp(movement, username) { progress ->
                                _state.value = _state.value.copy(tripProgress = progress)
                            }
                        }
                    ) {
                        is com.trindade.app.aero.ErpTrip.Done -> {
                            _state.value = _state.value.copy(
                                quantities = emptyMap(),
                                notice = autoReadSalida(movement, trip.value),
                            )
                        }
                        com.trindade.app.aero.ErpTrip.TimedOut,
                        is com.trindade.app.aero.ErpTrip.Failed ->
                            _state.value = _state.value.copy(
                                quantities = emptyMap(),
                                notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_timeout_verify)),
                            )
                    }
                } finally {
                    clock.cancel()
                }
            } catch (cancelledError: kotlinx.coroutines.CancellationException) {
                // Cancelar la espera cancela el trabajo: el estado que queda es el persistido
                // (confirmado / pendiente / incierto), nunca un éxito inventado.
                cancelled = true
                _state.value = _state.value.copy(
                    notice = SalidaNotice("", isError = false, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_wait_cancelled)),
                )
                throw cancelledError
            } finally {
                erpTripJob = null
                _state.value = _state.value.copy(submitting = false, erpWaitSeconds = null, tripProgress = null)
                if (!cancelled) {
                    val day = runCatchingCancellable { repository.day(_state.value.date) }.getOrDefault(_state.value.day)
                    val history = runCatchingCancellable { repository.history() }.getOrDefault(_state.value.history)
                    _state.value = _state.value.copy(day = day, history = history)
                }
            }
        }
        erpTripJob = job
    }

    private var resendInFlight = false

    fun retryPending(username: String?) {
        if (resendInFlight || _state.value.submitting) return
        resendInFlight = true
        val job = viewModelScope.launch {
            try {
                val outcome = repository.retryPending(null, username) { progress ->
                    _state.value = _state.value.copy(tripProgress = progress)
                }
                _state.value = _state.value.copy(
                    history = runCatchingCancellable { repository.history() }.getOrDefault(_state.value.history),
                    notice = salidaErpNotice(outcome),
                )
            } finally {
                resendInFlight = false
                _state.value = _state.value.copy(tripProgress = null)
            }
        }
        erpTripJob = job
    }

    companion object {
        /** La fecha de planta: São Paulo, nunca la del teléfono. */
        fun saoPauloDate(now: Date = Date()): String {
            val format = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            format.timeZone = TimeZone.getTimeZone("America/Sao_Paulo")
            return format.format(now)
        }
    }

    /**
     * Sube una foto a un movimiento y refresca el histórico.
     *
     * La foto se comprime antes de llegar acá, y el histórico se vuelve a leer después: la tarjeta muestra lo que
     * el servidor guardó, no lo que la pantalla creía que había guardado.
     */
    fun attachPhoto(movementId: Int, jpeg: ByteArray) {
        viewModelScope.launch {
            val result = repository.attachPhoto(movementId, jpeg)
            val message = when (result) {
                SalidaPhotoOutcome.Saved -> com.trindade.app.R.string.salida_photo_saved
                SalidaPhotoOutcome.Limit -> com.trindade.app.R.string.salida_photo_limit_error
                SalidaPhotoOutcome.Failed -> com.trindade.app.R.string.salida_photo_save_error
            }
            _state.value = _state.value.copy(
                notice = SalidaNotice("", isError = result != SalidaPhotoOutcome.Saved, localizedMessage = com.trindade.app.ui.UiText.of(message)),
            )
            if (result == SalidaPhotoOutcome.Saved) refreshHistory()
        }
    }

    suspend fun photoBytes(photoId: Int): ByteArray? = repository.photoBytes(photoId)

    /** La selección completa se rechaza cuando excede el cupo del movimiento. */
    fun photoLimitExceeded() {
        _state.value = _state.value.copy(
            notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_photo_limit_error)),
        )
    }

    /** El histórico ya no contiene el movimiento que abrió el selector. */
    fun photoMovementUnavailable() {
        _state.value = _state.value.copy(
            notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_photo_movement_unavailable)),
        )
    }

    /** Comprime y sube una foto elegida en la galería, por su ruta local. */
    fun attachPhotoFromPath(movementId: Int, path: String) {
        val engine = compressor ?: return
        viewModelScope.launch {
            try {
                val jpeg = engine.compressToJpeg(path) ?: run {
                    _state.value = _state.value.copy(notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_photo_read_error)))
                    return@launch
                }
                attachPhoto(movementId, jpeg)
            } finally {
                // La copia en `cacheDir` -- la que dejó la cámara o el carrete -- existe sólo para subir la foto:
                // guardarla dejaba crecer la caché del teléfono con cada captura de la jornada.
                runCatching { java.io.File(path).delete() }
            }
        }
    }

    /** Borra una foto del movimiento. */
    fun deletePhoto(photoId: Int) {
        viewModelScope.launch {
            val removed = repository.deletePhoto(photoId)
            if (removed) refreshHistory()
            else _state.value = _state.value.copy(notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_photo_delete_error)))
        }
    }

    private suspend fun refreshHistory() {
        val days = runCatchingCancellable { repository.history() }.getOrDefault(_state.value.history)
        _state.value = _state.value.copy(history = days)
    }

    /**
     * El texto del día elegido, listo para el share. Vacío cuando el día no tiene movimientos.
     *
     * Las etiquetas llegan de la pantalla -- es quien sabe en qué idioma está la app -- y por defecto son las del
     * portugués, que es la tabla de la web.
     */
    fun dayShareText(labels: SalidaSummaryLabels = SalidaSummaryLabels()): String {
        val chosen = _state.value.historyDate ?: _state.value.date
        val day = _state.value.history.firstOrNull { it.date == chosen }
        // El día del archivo puede faltar y el ERP tener asientos igual: se arma el texto con lo que haya.
        val erp = _state.value.salidaDay?.takeIf { _state.value.salidaDay?.date == chosen }?.operators.orEmpty()
        if (day == null && erp.none { operator -> operator.products.any { it.units > 0 } }) return ""
        return salidaDaySummaryText(
            date = day?.date ?: chosen,
            movements = day?.movements.orEmpty(),
            abbreviations = abbreviationsSource?.table ?: com.trindade.app.massas.WhatsappAbbreviations.EMPTY,
            labels = labels,
            erpOperators = erp,
        )
    }

    /**
     * Lee del servidor las salidas del día elegido, sin tocar Trindade ni el ERP.
     *
     * Es la misma lectura que alimenta el bloque de Salidas del Relatório (`reportsRepository.salidaDay`), y trae
     * lo que el ERP registró más lo que se lanzó aquí. Se llama al abrir el día de hoy.
     */
    fun loadSalidaDay(date: String) {
        val reports = reportsRepository ?: return
        viewModelScope.launch {
            val day = runCatchingCancellable { reports.salidaDay(date) }.getOrNull()
            _state.value = _state.value.copy(
                // Una lectura que falla no borra el día que ya estaba en pantalla, y no reclama un error si hay
                // datos válidos: el operario sigue leyendo lo que tenía y el fallo es de la última lectura.
                salidaDay = day ?: _state.value.salidaDay,
                erpError = if (day == null && _state.value.salidaDay == null) {
                    com.trindade.app.ui.UiText.of(com.trindade.app.R.string.report_salida_read_error)
                } else {
                    null
                },
                lastSyncedAt = aeroSettingsStore?.syncedAt(date) ?: _state.value.lastSyncedAt,
            )
        }
    }

    /**
     * Reenvía una baja pendiente y devuelve qué contestó el viaje.
     *
     * El resultado entero, y no un número: quien sincroniza el día necesita saber cuántas salieron y si Trindade
     * se quedó con el veredicto, porque el resumen de la sincronización no puede decir «listo» sobre eso.
     */
    private suspend fun resendNow(movement: SalidaCreateResponseMovement): SalidaErpOutcome? {
        val items = repository.pendingItemCount(movement)
        val trip = com.trindade.app.aero.withErpTimeout(com.trindade.app.aero.erpBatchTimeoutMs(items)) {
            repository.retryPending(movement, movement.username)
        }
        return (trip as? com.trindade.app.aero.ErpTrip.Done)?.value
    }

    fun onHistoryPhoneChange(phone: String) {
        _state.value = _state.value.copy(historyPhone = phone)
    }

    /** El enlace del día elegido: con teléfono abre ese chat; sin teléfono deja elegir el chat. */
    fun historyWhatsAppLink(labels: SalidaSummaryLabels = SalidaSummaryLabels()): String? {
        val text = dayShareText(labels)
        if (text.isBlank()) return null
        return com.trindade.app.ui.waMeLink(_state.value.historyPhone, text)
            ?: com.trindade.app.ui.whatsAppShareLink(text)
    }

    /**
     * Un movimiento está pendiente cuando el ERP no lo aceptó: o nunca se intentó, o el viaje falló.
     *
     * Reconciliado y parcial no se reenvían: el asiento ya existe en la empresa y reintentar duplicaría la baja.
     */
    fun isPending(movement: com.trindade.app.contract.models.SalidaCreateResponseMovement): Boolean {
        val erp = movement.erp?.status?.value?.lowercase()
        val reconciliation = movement.reconciliation.status.value.lowercase()
        if (reconciliation == "reconciled") return false
        if (erp != "sent" && repository.hasPendingOutbox(movement.id)) return true
        if (reconciliation == "partial" || erp == "partial") {
            // Parcial con items enviables conocidos (fallidos ciertos junto a
            // inciertos/confirmados bloqueados): esos sí se reenvían.
            val blocked = movement.erpBlockedItemIds.toSet() + movement.reconciliation.matchedItemIds
            return movement.items.any { it.id !in blocked }
        }
        return erp == null || erp == "failed"
    }

    /** Los pendientes del día elegido, que es lo que la cabecera cuenta. */
    fun isUncertain(movement: com.trindade.app.contract.models.SalidaCreateResponseMovement): Boolean =
        repository.hasUncertain(movement)

    fun pendingCount(): Int {
        val chosen = _state.value.historyDate ?: _state.value.date
        val day = _state.value.history.firstOrNull { it.date == chosen } ?: return 0
        return day.movements.count { isPending(it) }
    }

    /** Reenvía la cola al ERP con el mismo cliente que usa el lanzamiento. */
    /** Lo que el operario acaba de leer: se cierra solo cuando él lo cierra. */
    fun dismissNotice() {
        // Cerrar consume la marca de «recién lanzada»: la pantalla decide la navegación antes de llegar acá.
        _state.value = _state.value.copy(notice = null, launchJustStored = false)
    }

    /** Si el aviso que se está cerrando corresponde a una baja recién registrada. */
    fun noticeFollowsLaunch(): Boolean = _state.value.launchJustStored

    /** El error del espejo también es una ventana: se explica una vez, no debajo de un botón. */
    fun dismissErpError() {
        _state.value = _state.value.copy(erpError = null)
    }

    /** Pide confirmación para retirar un borrador; el servidor decide si se puede. */
    fun requestDeleteMovement(movement: SalidaCreateResponseMovement) {
        _state.value = _state.value.copy(deleteCandidate = movement, notice = null)
    }

    fun cancelDeleteMovement() {
        _state.value = _state.value.copy(deleteCandidate = null)
    }

    /**
     * Retira el borrador confirmado y vuelve a leer el día.
     *
     * La tarjeta se va sola porque el día se recarga; el mensaje -- el del servidor cuando rechaza, el propio
     * cuando borra -- se dice en una ventana, no en un cartel dentro de la lista.
     */
    private var deleteInFlight = false

    fun confirmDeleteMovement() {
        val movement = _state.value.deleteCandidate ?: return
        if (deleteInFlight) return
        deleteInFlight = true
        _state.value = _state.value.copy(deleteCandidate = null)
        viewModelScope.launch {
            try {
                applyDeleteOutcome(movement, repository.deleteMovement(movement.id))
            } finally {
                deleteInFlight = false
            }
        }
    }

    /** Entrada explícita al override de un movimiento bloqueado: solo Administrador y nunca en un bloqueo absoluto. */
    fun requestLockedDeleteOverride(movement: SalidaCreateResponseMovement, viewerIsAdmin: Boolean) {
        if (!viewerIsAdmin || deleteInFlight || salidaLockIsAbsolute(movement)) return
        _state.value = _state.value.copy(lockedDeleteCandidate = movement)
    }

    /** Override admin de un borrado bloqueado: solo con motivo explícito, nunca automático. */
    fun confirmLockedDeleteOverride(reason: String, viewerIsAdmin: Boolean) {
        val movement = _state.value.lockedDeleteCandidate ?: return
        val override = ErpLockOverride.of(reason) ?: return
        if (!viewerIsAdmin || deleteInFlight) return
        if (salidaLockIsAbsolute(movement)) {
            _state.value = _state.value.copy(
                lockedDeleteCandidate = null,
                notice = SalidaNotice(
                    "",
                    isError = true,
                    localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_locked_absolute_body),
                ),
            )
            return
        }
        deleteInFlight = true
        _state.value = _state.value.copy(lockedDeleteCandidate = null)
        viewModelScope.launch {
            try {
                applyDeleteOutcome(movement, repository.deleteMovement(movement.id, override))
            } finally {
                deleteInFlight = false
            }
        }
    }

    fun dismissLockedDelete() {
        _state.value = _state.value.copy(lockedDeleteCandidate = null)
    }

    private fun applyDeleteOutcome(movement: SalidaCreateResponseMovement, outcome: SalidaDeleteOutcome) {
        when (outcome) {
            is SalidaDeleteOutcome.Deleted -> {
                _state.value = _state.value.withoutMovement(movement.id).copy(
                    notice = SalidaNotice(
                        message = "",
                        isError = false,
                        localizedMessage = com.trindade.app.ui.UiText.of(
                            com.trindade.app.R.string.salida_delete_done_detail,
                            salidaProductsLabel(movement),
                            movement.displayName.ifBlank { movement.username },
                            movement.movementDate,
                        ),
                    ),
                )
                refresh()
            }
            SalidaDeleteOutcome.Locked ->
                _state.value = _state.value.copy(lockedDeleteCandidate = movement)
            SalidaDeleteOutcome.AbsoluteLocked ->
                _state.value = _state.value.copy(
                    lockedDeleteCandidate = null,
                    notice = SalidaNotice(
                        "",
                        isError = true,
                        localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_locked_absolute_body),
                    ),
                )
            SalidaDeleteOutcome.OverrideForbidden ->
                _state.value = _state.value.copy(
                    lockedDeleteCandidate = null,
                    notice = SalidaNotice(
                        "",
                        isError = true,
                        localizedMessage = com.trindade.app.ui.UiText.of(
                            com.trindade.app.R.string.erp_locked_override_forbidden,
                        ),
                    ),
                )
            is SalidaDeleteOutcome.Failed ->
                _state.value = _state.value.copy(
                    notice = SalidaNotice(
                        "",
                        isError = true,
                        localizedMessage = if (outcome.message == "unreachable" || outcome.message == "delete-failed") {
                            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_delete_failed)
                        } else {
                            com.trindade.app.ui.UiText.literal(outcome.message)
                        },
                    ),
                )
        }
    }

    /**
     * Reenvía el documento que el histórico ofrece como pendiente.
     *
     * Se pasa el movimiento porque la cola local puede no existir: el servidor lo tiene en `failed` y sus ítems
     * alcanzan para rearmar el viaje con la fecha del documento, en vez de dejar al operario sin salida.
     *
     * La comprobación de propiedad no es sólo de la pantalla: el ViewModel también la hace, porque reenviar
     * escribe en la empresa a nombre del operario que lanzó la baja y una llamada de más no puede colarse.
     */

    private fun salidaProductsLabel(movement: SalidaCreateResponseMovement, onlyItemIds: Set<Int>? = null): String =
        movement.items
            .filter { onlyItemIds == null || it.id in onlyItemIds }
            .joinToString("; ") { "${it.productName} · ${it.quantity} un" }
            .ifBlank { movement.items.joinToString("; ") { "${it.productName} · ${it.quantity} un" } }

    private fun salidaVerdictNotice(
        movement: SalidaCreateResponseMovement,
        autoRead: Boolean,
    ): SalidaNotice {
        val products = salidaProductsLabel(movement)
        val operator = movement.displayName.ifBlank { movement.username }
        val date = movement.movementDate
        val matched = movement.reconciliation.matchedItemIds.toSet()
        val missingIds = movement.items.map { it.id }.filterNot { it in matched }.toSet()
        return when (movement.reconciliation.status.value.lowercase()) {
            "reconciled" -> SalidaNotice(
                message = "",
                isError = false,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    if (autoRead) com.trindade.app.R.string.salida_erp_auto_reconciled else com.trindade.app.R.string.salida_verify_reconciled,
                    products,
                    operator,
                    date,
                    movement.reconciliation.entLans.joinToString(", ").ifBlank { "—" },
                ),
            )
            "partial" -> SalidaNotice(
                message = "",
                isError = true,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    if (autoRead) com.trindade.app.R.string.salida_erp_auto_partial else com.trindade.app.R.string.salida_verify_partial,
                    salidaProductsLabel(movement, matched),
                    salidaProductsLabel(movement, missingIds),
                    operator,
                    date,
                ),
            )
            else -> SalidaNotice(
                message = "",
                isError = true,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    if (autoRead) com.trindade.app.R.string.salida_erp_auto_not_found else com.trindade.app.R.string.salida_verify_not_found,
                    products,
                    operator,
                    date,
                ),
            )
        }
    }

    /**
     * Auto-lectura Android: la escritura completa ya leyó el lado S con el read-attempt del plan y
     * el espejo concilia desde ese raw; acá solo se relee el histórico. Si la auto-lectura falló,
     * no se afirma conciliación y queda Verificar no ERP. Sin auto-lectura (fake/legacy) se cae a
     * la lectura E+S por read-attempts.
     */
    private suspend fun autoReadSalida(
        movement: SalidaCreateResponseMovement,
        outcome: SalidaErpOutcome,
    ): SalidaNotice {
        if (outcome !is SalidaErpOutcome.Complete || outcome.verdictRefusal != null) {
            return salidaErpNotice(outcome, movement)
        }
        if (outcome.autoRead is com.trindade.app.aero.AeroAutoReadOutcome.Failed) {
            return SalidaNotice(
                message = "",
                isError = true,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    com.trindade.app.R.string.salida_erp_auto_failed,
                    salidaProductsLabel(movement),
                    movement.displayName.ifBlank { movement.username },
                    movement.movementDate,
                ),
            )
        }
        val settings = aeroSettingsStore?.load()
        val dispatcher = aeroDispatcher
        if (outcome.autoRead is com.trindade.app.aero.AeroAutoReadOutcome.NotAttempted &&
            (settings == null || dispatcher == null)
        ) {
            return SalidaNotice(
                message = "",
                isError = true,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    com.trindade.app.R.string.salida_erp_auto_failed,
                    salidaProductsLabel(movement),
                    movement.displayName.ifBlank { movement.username },
                    movement.movementDate,
                ),
            )
        }
        val syncFailed = outcome.autoRead is com.trindade.app.aero.AeroAutoReadOutcome.NotAttempted &&
            dispatcher!!.syncDay(settings!!, movement.movementDate, sides = listOf("S")) is
            com.trindade.app.aero.AeroSyncOutcome.Failed
        return when {
            syncFailed -> SalidaNotice(
                message = "",
                isError = true,
                localizedMessage = com.trindade.app.ui.UiText.of(
                    com.trindade.app.R.string.salida_erp_auto_failed,
                    salidaProductsLabel(movement),
                    movement.displayName.ifBlank { movement.username },
                    movement.movementDate,
                ),
            )
            else -> {
                val history = runCatchingCancellable { repository.history() }.getOrNull()
                val refreshed = history
                    ?.firstOrNull { it.date == movement.movementDate }
                    ?.movements
                    ?.firstOrNull { it.id == movement.id }
                if (history != null) {
                    _state.value = _state.value.copy(
                        history = history,
                        verifiedMissingMovementIds = if (
                            refreshed != null &&
                            salidaCardState(refreshed.erp?.status?.value, refreshed.reconciliation.status.value) == SalidaCardState.Unconfirmed
                        ) {
                            _state.value.verifiedMissingMovementIds + movement.id
                        } else {
                            _state.value.verifiedMissingMovementIds - movement.id
                        },
                    )
                }
                if (refreshed == null) {
                    SalidaNotice(
                        message = "",
                        isError = true,
                        localizedMessage = com.trindade.app.ui.UiText.of(
                            com.trindade.app.R.string.salida_erp_auto_failed,
                            salidaProductsLabel(movement),
                            movement.displayName.ifBlank { movement.username },
                            movement.movementDate,
                        ),
                    )
                } else {
                    salidaVerdictNotice(refreshed, autoRead = true)
                }
            }
        }
    }

    fun verifyMovement(movement: SalidaCreateResponseMovement) {
        val current = state.value
        // D1: failed verifies too -- it is the safe action before any resend, never a blind retry.
        if (movement.movementDate != saoPauloDate() ||
            !salidaNeedsVerifyBeforeResend(
                movement,
                verifiedMissing = movement.id in current.verifiedMissingMovementIds ||
                    (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !isUncertain(movement)),
                uncertain = isUncertain(movement),
            )
        ) return
        if (current.verifyingMovementId != null) {
            _state.value = current.copy(erpError = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_sync_in_progress))
            return
        }
        _state.value = current.copy(verifyingMovementId = movement.id, verifiedMissingMovementIds = current.verifiedMissingMovementIds - movement.id)
        viewModelScope.launch {
            try {
                val settings = aeroSettingsStore?.load()
                val dispatcher = aeroDispatcher
                if (settings == null || dispatcher == null) {
                    _state.value = state.value.copy(erpError = com.trindade.app.aero.AeroFailure.notConfigured.describe())
                    return@launch
                }
                when (val outcome = dispatcher.syncDay(settings, movement.movementDate, sides = listOf("S"))) {
                    is com.trindade.app.aero.AeroSyncOutcome.Failed -> _state.value = state.value.copy(erpError = outcome.failure.describe())
                    is com.trindade.app.aero.AeroSyncOutcome.Synced -> {
                        val history = runCatchingCancellable { repository.history() }.getOrNull()
                        val refreshed = history?.firstOrNull { it.date == movement.movementDate }?.movements?.firstOrNull { it.id == movement.id }
                        if (history == null || refreshed == null) {
                            _state.value = state.value.copy(erpError = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.report_salida_read_error))
                        } else {
                            val verifiedAbsent = refreshed.erpVerifiedAbsentItemIds.isNotEmpty() && !isUncertain(refreshed)
                            _state.value = state.value.copy(
                                history = history,
                                verifiedMissingMovementIds = if (verifiedAbsent || ((salidaCardState(refreshed.erp?.status?.value, refreshed.reconciliation.status.value) == SalidaCardState.Unconfirmed || salidaCardState(refreshed.erp?.status?.value, refreshed.reconciliation.status.value) == SalidaCardState.Failed || isUncertain(movement)) && !isUncertain(refreshed) && refreshed.reconciliation.status.value.lowercase() != "reconciled")) state.value.verifiedMissingMovementIds + movement.id else state.value.verifiedMissingMovementIds - movement.id,
                                notice = if (isUncertain(refreshed)) {
                                    SalidaNotice(
                                        "",
                                        isError = true,
                                        localizedMessage = com.trindade.app.ui.UiText.of(
                                            com.trindade.app.R.string.salida_verify_incomplete,
                                            salidaProductsLabel(refreshed),
                                            outcome.saved.skipped,
                                        ),
                                    )
                                } else {
                                    salidaVerdictNotice(refreshed, autoRead = false)
                                },
                            )
                        }
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value = state.value.copy(erpError = com.trindade.app.aero.AeroFailure(com.trindade.app.aero.AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE).describe())
            } finally {
                _state.value = state.value.copy(verifyingMovementId = null)
            }
        }
    }

    fun resendPending(
        movement: SalidaCreateResponseMovement? = null,
        viewerUsername: String = "",
        viewerIsAdmin: Boolean = false,
    ) {
        if (resendInFlight || _state.value.submitting) return
        resendInFlight = true
        val job = viewModelScope.launch {
            try {
                val verifiedMissing = movement != null &&
                    (movement.id in state.value.verifiedMissingMovementIds ||
                        (movement.erpVerifiedAbsentItemIds.isNotEmpty() && !isUncertain(movement)))
                // D1: the same rule the card draws -- a failed movement without a proven absence is
                // refused here too, so no caller can resend it blind.
                if (movement != null && (movement.movementDate != saoPauloDate() || !salidaOffersResend(
                        movement, viewerUsername, viewerIsAdmin,
                        isPending = isPending(movement),
                        verifiedMissing = verifiedMissing,
                        uncertain = isUncertain(movement),
                    ))
                ) {
                    _state.value = _state.value.copy(
                        notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_resend_not_owner)),
                    )
                    return@launch
                }
                if (movement != null) _state.value = state.value.copy(verifiedMissingMovementIds = state.value.verifiedMissingMovementIds - movement.id)
                val expectedItems = repository.pendingItemCount(movement)
                _state.value = _state.value.copy(erpWaitSeconds = 0)
                when (
                    val trip = com.trindade.app.aero.withErpTimeout(
                        com.trindade.app.aero.erpBatchTimeoutMs(expectedItems),
                    ) {
                        if (verifiedMissing && movement != null) {
                            repository.retryVerifiedMissing(movement) { progress ->
                                _state.value = _state.value.copy(tripProgress = progress)
                            }
                        } else {
                            repository.retryPending(movement, movement?.username) { progress ->
                                _state.value = _state.value.copy(tripProgress = progress)
                            }
                        }
                    }
                ) {
                    is com.trindade.app.aero.ErpTrip.Done -> {
                        val outcome = trip.value
                        _state.value = _state.value.copy(
                            notice = if (movement != null) {
                                autoReadSalida(movement, outcome)
                            } else {
                                salidaErpNotice(outcome)
                            },
                        )
                    }
                    com.trindade.app.aero.ErpTrip.TimedOut,
                    is com.trindade.app.aero.ErpTrip.Failed -> {
                        _state.value = _state.value.copy(
                            notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_resend_failed)),
                        )
                    }
                }
                refreshHistory()
            } finally {
                resendInFlight = false
                _state.value = _state.value.copy(tripProgress = null, erpWaitSeconds = null)
            }
        }
        erpTripJob = job
    }

    /** Las fotos del día elegido, con la misma regla que la miniatura: `publicUrl` y si no `url`. */
    fun daySharePhotoUrls(): List<String> {
        val chosen = _state.value.historyDate ?: _state.value.date
        return salidaSharePhotoUrls(_state.value.history.firstOrNull { it.date == chosen })
    }

    /** Las fotos del día elegido con su respaldo autenticado (`publicUrl`, luego `url`). */
    fun daySharePhotoCandidates(): List<List<String>> {
        val chosen = _state.value.historyDate ?: _state.value.date
        return salidaSharePhotoCandidates(_state.value.history.firstOrNull { it.date == chosen })
    }

    /**
     * Comparte el día con sus fotos en la hoja del sistema.
     *
     * Devuelve false cuando no hay fotos o no hay con qué bajarlas: la pantalla cae entonces al enlace de siempre.
     */
    fun shareDayWithPhotos(labels: SalidaSummaryLabels = SalidaSummaryLabels()): Boolean {
        val text = dayShareText(labels)
        val candidates = daySharePhotoCandidates()
        val manager = shareManager ?: return false
        val downloader = photoFiles ?: return false
        if (text.isBlank() || candidates.isEmpty()) return false
        val phoneLink = historyWhatsAppLink(labels)?.takeIf { _state.value.historyPhone.isNotBlank() }
        viewModelScope.launch { shareWithPhotosOrSayWhy(text, candidates, manager, downloader, candidates.size) }
        return true
    }

    /**
     * Comparte una baja suelta con sus fotos en la hoja del sistema.
     *
     * Es lo que la web hace con la tarjeta de un movimiento: el mismo texto de la tabla de abreviaturas y las
     * fotos de esa baja, no las del día. Sin fotos -- o si ninguna llegó -- el mensaje sale solo, porque la
     * acción no se pierde por una imagen que el servidor no entregó. Devuelve false sólo cuando no hay con qué
     * compartir, y la pantalla cae entonces al enlace de WhatsApp.
     */
    fun shareMovementWithPhotos(
        movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
        labels: SalidaSummaryLabels = SalidaSummaryLabels(),
    ): Boolean {
        val manager = shareManager ?: return false
        val text = salidaDaySummaryText(
            date = movement.movementDate,
            movements = listOf(movement),
            abbreviations = abbreviationsSource?.table ?: com.trindade.app.massas.WhatsappAbbreviations.EMPTY,
            labels = labels,
        )
        if (text.isBlank()) return false
        val candidates = movement.photos
            .map { com.trindade.app.reports.photoCandidateUrls(it.publicUrl, it.url) }
        val downloader = photoFiles
        if (candidates.isEmpty() || downloader == null) {
            manager.shareText(text)
            return true
        }
        viewModelScope.launch { shareWithPhotosOrSayWhy(text, candidates, manager, downloader, candidates.size) }
        return true
    }

    /**
     * Comparte con fotos y, si faltó alguna, lo dice en la fila.
     *
     * El mensaje incompleto no se manda: el operario lee que no se compartió y puede reintentar cuando la red de
     * planta entregue la foto.
     */
    private suspend fun shareWithPhotosOrSayWhy(
        text: String,
        candidates: List<List<String>>,
        manager: com.trindade.app.export.ShareManager,
        downloader: com.trindade.app.reports.ReportPhotoFiles,
        expectedPhotos: Int,
    ) {
        if (shareSalidaWithPhotosCandidates(text, candidates, manager, downloader, expectedPhotos) == SalidaShareOutcome.PhotosFailed) {
            _state.value = state.value.copy(
                notice = SalidaNotice("", isError = true, localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_share_photos_missing)),
            )
        }
    }

    /**
     * Abre un enlace de WhatsApp con el navegador o la app.
     *
     * Es la otra mitad del share: cuando la hoja del sistema no está -- o el operario elige mandarlo a un número --
     * el enlace es el camino, y la pantalla no tiene por qué saber de intents.
     */
    fun openWhatsAppLink(link: String): Boolean {
        if (link.isBlank()) return false
        return shareManager?.openLink(link) ?: false
    }

    /** El enlace de WhatsApp de un movimiento suelto: su texto, con o sin teléfono. */
    fun movementShareLink(
        movement: com.trindade.app.contract.models.SalidaCreateResponseMovement,
        labels: SalidaSummaryLabels = SalidaSummaryLabels(),
    ): String {
        val text = salidaDaySummaryText(
            date = movement.movementDate,
            movements = listOf(movement),
            abbreviations = abbreviationsSource?.table ?: com.trindade.app.massas.WhatsappAbbreviations.EMPTY,
            labels = labels,
        )
        return com.trindade.app.ui.waMeLink(_state.value.historyPhone, text)
            ?: com.trindade.app.ui.whatsAppShareLink(text)
            ?: ""
    }

    /**
     * Elige el día que el histórico muestra; null es hoy.
     *
     * Cambiar de día relee el archivo en vez de confiar en la copia en memoria: lo que la web (u otro teléfono)
     * lanzó mientras esta pantalla estaba abierta tiene que aparecer al elegir la fecha.
     */
    fun selectHistoryDate(date: String?) {
        _state.value = _state.value.copy(historyDate = date)
        refreshHistoryFromServer()
    }

    /**
     * Relee el archivo del servidor, conservando lo que ya se ve si la lectura falla.
     *
     * Al entrar al histórico y al volver a la app: una lectura de la apertura dejaba el archivo congelado y una
     * salida creada desde la web sólo aparecía tras reiniciar la app.
     */
    fun refreshHistoryFromServer() {
        viewModelScope.launch { refreshHistory() }
    }

    /** Pasa de «hoy más cinco» a todas las fechas, y vuelve. */
    fun toggleHistoryAll() {
        _state.value = _state.value.copy(historyAll = !_state.value.historyAll)
    }
}

/** Sin el movimiento en ningún día: lo que la pantalla dibuja después de una baja confirmada. */
internal fun SalidaUiState.withoutMovement(movementId: Int): SalidaUiState = copy(
    day = day.filterNot { it.id == movementId },
    history = history.map { day -> day.copy(movements = day.movements.filterNot { it.id == movementId }) },
)

/** La frase del viaje, localizada pt/es, que la ventana de resultado dice sin negativa que leer. */
internal fun SalidaErpOutcome.localizedNotice(): SalidaNotice = when (this) {
    is SalidaErpOutcome.Complete -> SalidaNotice("", false, com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_complete, documents))
    is SalidaErpOutcome.Partial -> SalidaNotice(
        "",
        true,
        if (com.trindade.app.aero.isAeroDeadlockDetail(message)) {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_deadlock_verify)
        } else if (uncertain) {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_uncertain_verify_first)
        } else {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_partial, sent, failed)
        },
    )
    is SalidaErpOutcome.Failed -> SalidaNotice(
        "",
        true,
        if (com.trindade.app.aero.isAeroDeadlockDetail(message)) {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_deadlock_verify)
        } else if (uncertain) {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.erp_uncertain_verify_first)
        } else {
            com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_failed_pending)
        },
    )
    SalidaErpOutcome.NotConfigured -> SalidaNotice("", true, com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_not_configured))
    SalidaErpOutcome.Skipped -> SalidaNotice("", false, com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_stored))
    SalidaErpOutcome.InFlight -> SalidaNotice("", true, com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_in_flight))
}

/**
 * La negativa por fecha, en su propia frase.
 *
 * Es accionable y no un código: dice que el veredicto no se guardó, que hay que mirar la fecha del movimiento y que
 * reenviarlo no lo va a arreglar. La ventana la dibuja como error, así que el éxito no se anuncia encima.
 */
internal fun salidaOutsideTodayNotice(): SalidaNotice = SalidaNotice(
    message = "",
    isError = true,
    localizedMessage = com.trindade.app.ui.UiText.of(com.trindade.app.R.string.salida_erp_result_outside_today),
)

/**
 * El aviso de un viaje al ERP.
 *
 * La negativa por fecha va primero: si el servidor no guardó el veredicto, contarlo como un envío registrado sería
 * decir lo contrario de lo que pasó. El resto de los desenlaces se cuenta como siempre.
 */
internal fun salidaErpNotice(
    outcome: SalidaErpOutcome,
    movement: SalidaCreateResponseMovement? = null,
): SalidaNotice = when (outcome.verdictRefusal) {
    SalidaErpVerdictRefusal.OUTSIDE_TODAY -> salidaOutsideTodayNotice()
    SalidaErpVerdictRefusal.RECORD_FAILED -> SalidaNotice(
        message = "",
        isError = true,
        localizedMessage = com.trindade.app.ui.UiText.of(
            com.trindade.app.R.string.salida_erp_result_record_failed,
            movement?.let { candidate ->
                candidate.items.joinToString("; ") { "${it.productName} · ${it.quantity} un" } +
                    " · " + candidate.displayName.ifBlank { candidate.username } +
                    " · " + candidate.movementDate
            } ?: "salida",
        ),
    )
    null -> outcome.localizedNotice()
}

/** Si el viaje cuenta como una baja enviada, que es lo que la sincronización del día suma. */
internal fun SalidaErpOutcome?.countsAsSent(): Boolean = when (this) {
    is SalidaErpOutcome.Complete -> true
    is SalidaErpOutcome.Partial -> sent > 0
    else -> false
}

/**
 * Si el viaje al ERP terminó bien.
 *
 * Sólo `Complete` lo es, y sólo si Trindade guardó su veredicto. Que la baja se haya guardado en Trindade no
 * convierte en éxito un envío que no ocurrió: `NotConfigured` y `Skipped` son un pendiente -- el ERP nunca lo
 * recibió --, `Partial` dejó productos afuera y la negativa por fecha dejó el veredicto sin registrar. El tono de la
 * ventana cuenta lo que pasó con la planta y con el archivo, no lo que pasó con el teléfono.
 */
internal fun salidaErpOutcomeSucceeded(outcome: SalidaErpOutcome): Boolean =
    outcome is SalidaErpOutcome.Complete && outcome.verdictRefusal == null

/** Las fotos del día elegido en pares ordenados (`publicUrl` y respaldo `url`). */
internal fun salidaSharePhotoCandidates(
    day: com.trindade.app.contract.models.SalidaHistoryResponseDaysInner?,
): List<List<String>> = day?.movements.orEmpty()
    .flatMap { movement -> movement.photos }
    .map { photo -> com.trindade.app.reports.photoCandidateUrls(photo.publicUrl, photo.url) }
    .filter { it.isNotEmpty() }

/** Las fotos que acompañan al mensaje del día, con la regla de la miniatura: `publicUrl` y si no `url`. */
internal fun salidaSharePhotoUrls(
    day: com.trindade.app.contract.models.SalidaHistoryResponseDaysInner?,
): List<String> = salidaSharePhotoCandidates(day).mapNotNull { it.firstOrNull() }

/**
 * Baja las fotos y abre la hoja del sistema con el texto.
 *
 * Si ninguna llegó, el mensaje sale solo (o por enlace directo si existe [fallbackLink]): la acción no se pierde
 * por una foto que el servidor no entregó. Devuelve true cuando la hoja recibió archivos.
 */
/** Las tres respuestas de compartir con fotos: llegaron todas, no había, o faltó alguna. */
internal enum class SalidaShareOutcome { SharedWithPhotos, NoPhotosExpected, PhotosFailed }

internal suspend fun shareSalidaWithPhotosCandidates(
    text: String,
    candidates: List<List<String>>,
    shareManager: com.trindade.app.export.ShareManager,
    photoFiles: com.trindade.app.reports.ReportPhotoFiles,
    // Cuántas fotos constan en el reporte. Una foto sin URL utilizable se esperaba igual: no llegó.
    expectedPhotos: Int = candidates.count { options -> options.any { it.isNotBlank() } },
    fallbackLink: String? = null,
): SalidaShareOutcome {
    if (text.isBlank()) return SalidaShareOutcome.PhotosFailed
    val expected = expectedPhotos
    if (expected <= 0) return SalidaShareOutcome.NoPhotosExpected
    val files = photoFiles.downloadWithFallbacks(candidates)
    // Con fotos esperadas, una que no llega es un fallo: ni la hoja con archivos incompletos, ni el texto solo, ni
    // el enlace. El operario cree que mandó evidencia, y medio mensaje es peor que ninguno.
    if (files.size != expected) return SalidaShareOutcome.PhotosFailed
    shareManager.shareTextWithPhotos(text, files)
    return SalidaShareOutcome.SharedWithPhotos
}

internal suspend fun shareSalidaWithPhotos(
    text: String,
    urls: List<String>,
    shareManager: com.trindade.app.export.ShareManager,
    photoFiles: com.trindade.app.reports.ReportPhotoFiles,
): Boolean = shareSalidaWithPhotosCandidates(
    text = text,
    candidates = urls.mapNotNull { url -> url.takeIf { it.isNotBlank() }?.let(::listOf) },
    shareManager = shareManager,
    photoFiles = photoFiles,
) == SalidaShareOutcome.SharedWithPhotos
