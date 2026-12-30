package com.trindade.app.massas

import androidx.annotation.StringRes
import com.trindade.app.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.aero.erpBatchTimeoutMs
import com.trindade.app.aero.erpProgressSeconds
import com.trindade.app.aero.withErpTimeout
import com.trindade.app.aero.AERO_CLOSED_DAY_CODE
import com.trindade.app.aero.AERO_QUEUE_EXPIRED_CODE
import com.trindade.app.aero.AERO_QUEUE_MALFORMED_CODE
import com.trindade.app.aero.AeroQueueRead
import com.trindade.app.aero.AeroQueueRejection
import com.trindade.app.aero.AeroDispatchOutcome
import com.trindade.app.aero.AeroFailure
import com.trindade.app.aero.AeroFailureCode
import com.trindade.app.aero.AeroAutoReadOutcome
import com.trindade.app.aero.AeroDispatchRequest
import com.trindade.app.aero.AeroDispatcher
import com.trindade.app.aero.AeroErpMovement
import com.trindade.app.aero.AeroQueue
import com.trindade.app.aero.AeroQueueItem
import com.trindade.app.aero.AeroQueuePort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroSyncOutcome
import com.trindade.app.aero.toLogic
import com.trindade.app.admin.UsersRepository
import com.trindade.app.admin.UserWriteResult
import com.trindade.app.auth.AuthRepository
import com.trindade.app.contract.models.CreateAdminUserRequest
import com.trindade.app.contract.models.ProfileResponseUser
import com.trindade.app.network.CreateMassasLaunchItem
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.ErpLockOverride
import com.trindade.app.network.MassasLaunchDayView
import com.trindade.app.network.isErpLocked
import com.trindade.app.share.deriveUsername
import com.trindade.app.ui.UiText
import com.trindade.app.ui.filterPhoneDigits
import com.trindade.app.ui.whatsAppShareLink
import com.trindade.app.ui.waMeLink
import dagger.hilt.android.lifecycle.HiltViewModel
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class MassaConfirmItem(
    val productCode: String,
    val productName: String?,
    val boxes: Int,
    val units: Int,
)

@HiltViewModel
class MassasLaunchViewModel @Inject constructor(
    private val repository: MassasRepository,
    private val authRepository: AuthRepository,
    private val aeroSettingsStore: AeroSettingsPort,
    private val aeroQueueStore: AeroQueuePort,
    private val aeroDispatcher: AeroDispatcher,
    private val usersRepository: UsersRepository? = null,
    // The approved abbreviations travel with the message, not with a screen: a message built without them would
    // be a message with full catalogue names, which is exactly what this pass removed.
    private val abbreviationsSource: WhatsappAbbreviationsSource? = null,
) : ViewModel() {

    companion object {
        /** The wall clock the operator reads on the sync line, in the plant's own timezone. */
        fun nowLabel(): String {
            val format = SimpleDateFormat("HH:mm", Locale.US)
            format.timeZone = TimeZone.getTimeZone("America/Sao_Paulo")
            return format.format(java.util.Date())
        }

        fun saopauloToday(): String {
            val format = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            format.timeZone = TimeZone.getTimeZone("America/Sao_Paulo")
            return format.format(java.util.Date())
        }
    }

    data class UiState(
        val date: String = saopauloToday(),
        val dayView: MassasLaunchDayView? = null,
        val quantities: Map<String, String> = emptyMap(),
        val isLoading: Boolean = false,
        val isSubmitting: Boolean = false,
        /** Segundos de espera al ERP desde que empezó el viaje; null cuando no hay viaje en curso. */
        val erpWaitSeconds: Int? = null,
        /** True mientras el diálogo visible sea el de un lanzamiento recién guardado. */
        val launchJustStored: Boolean = false,
        val isPollingActive: Boolean = false,
        val editingLaunchId: Int? = null,
        val editingBoxes: String = "",
        val deleteConfirmLaunchId: Int? = null,
        val currentUser: ProfileResponseUser? = null,
        val phone: String = "",
        val noticeMessage: UiText? = null,
        val errorMessage: UiText? = null,
        val showHelpDialog: Boolean = false,
        val showConfirmLaunchDialog: Boolean = false,
        val confirmItems: List<MassaConfirmItem> = emptyList(),
        val resultDialogMessage: UiText? = null,
        val resultDialogIsSuccess: Boolean = false,
        /**
         * The worker the lower sections are filtered by, as the normalised name.
         *
         * A name and not an account: the operator who typed on the company tablet has no `user_id` here, and
         * filtering by id would hide his boxes from both sections.
         */
        val selectedOperatorKey: String? = null,
        val selectedProductCode: String? = null,
        val isReadOnly: Boolean = false,
        /** The integration as this device holds it; blank credentials mean "not configured yet". */
        val aeroSettings: AeroSettings = AeroSettings(),
        /** The plant's day, as the last sync stored it on the backend. */
        val aeroMirror: List<AeroErpMovement> = emptyList(),
        /** Local time of the last successful sync, or null when this day was never synced. */
        val aeroSyncedAt: String? = null,
        val isSyncingAero: Boolean = false,
        /** The universal filter over the unified table: an operator key, empty for everyone. */
        val operatorFilter: String = "",
        /** The search box: a product code, a name or an operator, matched on both sides. */
        val unifiedQuery: String = "",
        /** Launch ids this device already marked as loaded on the company tablet. */
        /** Operators whose seats were rejected because the account is inactive. */
        val inactiveOperators: Set<String> = emptySet(),
        /** How many launches are still waiting in the persisted queue, for the retry button to say. */
        val queuedLaunches: Int = 0,
        val sendingLaunchIds: Set<Int> = emptySet(),
        val dispatchedLaunchIds: Set<Int> = emptySet(),
        val verifyingLaunchIds: Set<Int> = emptySet(),
        val verifiedMissingLaunchIds: Set<Int> = emptySet(),
        /**
         * Lanzamientos cuyo item de la cola local persistida quedó incierto: el viaje pudo grabar en el
         * ERP y la fila no lo sabe todavía. La tabla lo lee para dibujar «Enviar» deshabilitado con su
         * motivo en vez de ofrecerlo activo y negarlo al tocar, que es lo que el desenlace hacía cuando
         * la incertidumbre vivía solo en la cola y no en el estado del servidor (`erpDispatchState`).
         */
        val queueUncertainLaunchIds: Set<Int> = emptySet(),
        /**
         * La temporal del operario recién creado desde un asiento, para mostrarla una sola vez en
         * su diálogo. Al cerrarlo se limpia: el servidor no la vuelve a entregar.
         */
        val operatorTemporaryPassword: String? = null,
        val operatorTemporaryUsername: String? = null,
        val operatorTemporaryDisplayName: String? = null,
        /** Edición/borrado bloqueado por el ERP a la espera de override admin con motivo. */
        val lockedOverrideLaunchId: Int? = null,
        val lockedOverrideBoxes: Int? = null,
    ) {
        /** True when a launch can be sent to the plant without asking the operator anything else. */
        val aeroReady: Boolean get() = aeroSettings.ready

        /** The day in one table, with the three states the plant actually has. */
        val unifiedRows: List<MassasUnifiedRow>
            get() = massasUnifiedRows(
                input = MassasUnifiedInput(
                    launches = dayView?.launches.orEmpty(),
                    movements = aeroMirror,
                    products = dayView?.products.orEmpty().map {
                        AeroImportProduct(code = it.code, name = it.name, unitsPerBox = it.unitsPerBox)
                    },
                ),
                operatorFilter = operatorFilter,
            ).filter { row ->
                val query = unifiedQuery.trim().lowercase()
                query.isEmpty() ||
                    row.productCode.lowercase().contains(query) ||
                    row.productName.lowercase().contains(query) ||
                    row.operatorKey.contains(query)
            }

        val displayedRows: List<MassasUnifiedRow>
            get() = unifiedRows.filter { row ->
                (selectedOperatorKey == null || row.operatorKey == selectedOperatorKey) &&
                    (selectedProductCode == null || row.productCode == selectedProductCode)
            }

        val unifiedBalance: MassasBalance get() = massasBalance(unifiedRows)
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var pollingJob: Job? = null
    private var isScreenActive: Boolean = false

    /**
     * Una lectura del día en vuelo, venga del botón o del camino automático.
     *
     * No es `isSyncingAero`: aquel dibuja el indicador del botón, y la lectura que sigue a un lanzamiento no
     * tiene un botón esperando. Este sólo impide que dos lecturas se pisen; el indicador queda para la prensa.
     */
    private var readInFlight = false

    /**
     * La única salida al ERP, de a una.
     *
     * El lote, el reintento de una fila y el drenaje de la cola escriben la misma cola persistida: leerla en
     * dos corrutinas y escribir cada una su copia deja el trabajo de la primera borrado por la segunda, y el
     * mismo `launchId` puede viajar dos veces. El mutex cubre la lectura de la cola, el despacho y su
     * escritura, que es la unidad que tiene que ser atómica.
     */
    private val erpDispatchMutex = Mutex()

    /**
     * Asientos que esta sesión ya entregó al ERP.
     *
     * El espejo tarda en reflejarlos, y en esa ventana la fila todavía se dibuja pendiente: sin esta marca, un
     * segundo toque reenviaría lo que el primero acaba de mandar.
     */
    private val dispatchedLaunchIds = mutableSetOf<Int>()
    private val rowSendLock = Any()

    init {
        loadCurrentUser()
        loadAeroSettings()
        loadDay(state.value.date)
    }

    /**
     * Reads the integration and the stored mirror for the current day.
     *
     * The mirror is kept on the backend rather than on the phone, so two tablets looking at the same morning
     * see the same seats; this device only remembers when it last asked.
     */
    /**
     * Relee la integración desde el almacén y la deja en el estado.
     *
     * El estado guardaba una fotografía de los ajustes tomada al nacer el view model, y ningún camino volvía
     * a mirar el almacén: quien configuraba su acceso ERP con la app abierta seguía lanzando con la copia
     * vacía hasta cerrar y reabrir la app, que era el incidente que esta relectura cierra. Salida nunca lo
     * tuvo porque lee las credenciales en cada envío; acá cada camino al ERP empieza por esta relectura, y el
     * estado se actualiza con lo mismo para que la pantalla -- que decide con `aeroReady` si ofrece lanzar --
     * lea el mismo hecho que el envío.
     */
    private suspend fun freshAeroSettings(): AeroSettings {
        val settings = aeroSettingsStore.load()
        _state.value = _state.value.copy(
            aeroSettings = settings,
            // La hora del espejo tiene dos fuentes y la del almacén local sólo manda cuando sabe alguna: el
            // espejo guardado en el servidor trae la suya, y pisarla con el «nada» del almacén dejaba la
            // pantalla sin la hora de la última lectura al abrir un día pasado con la cola por drenar.
            aeroSyncedAt = aeroSettingsStore.syncedAt(state.value.date) ?: _state.value.aeroSyncedAt,
        )
        return settings
    }

    private fun loadAeroSettings() {
        viewModelScope.launch {
            freshAeroSettings()
            // The stored mirror is Trindade's, not this phone's: it is read whether or not the device holds
            // ERP credentials, because a tablet someone else configured still has to see the plant's seats.
            refreshMirror(state.value.date)
        }
    }
    /**
     * Fills the mirror with what Trindade stored for [date], unless the operator already moved on.
     *
     * The read is a round trip and the date can change inside it: opening 30/10 and jumping to 31/10 used to
     * paint the first answer over the second day, which reads as the ERP having seats for a day it never saw.
     * The date is the token -- an answer for a day that is no longer on screen is dropped, not merged.
     */
    private suspend fun refreshMirror(date: String) {
        val stored = repository.storedAeroMovements(date) ?: return
        if (state.value.date != date) return
        _state.value = _state.value.copy(
            aeroMirror = stored.movements.map { it.toLogic() },
            aeroSyncedAt = stored.syncedAt ?: state.value.aeroSyncedAt,
        )
    }

    private fun loadCurrentUser() {
        viewModelScope.launch { setViewer(authRepository.profile()) }
    }

    /**
     * El único lugar donde se escribe quién está mirando.
     *
     * La pantalla decide con este dato qué filas puede operar, y el view model vuelve a preguntar lo mismo antes
     * de mandar nada: sin saber quién mira, no se opera la fila de nadie. Los tests lo usan para describir esa
     * persona sin levantar el perfil por red.
     */
    internal fun setViewer(profile: ProfileResponseUser?) {
        _state.value = _state.value.copy(currentUser = profile)
    }

    fun onScreenActive(active: Boolean) {
        isScreenActive = active
        val isToday = state.value.date == saopauloToday()
        if (active && isToday) {
            // Volver a la pantalla es el momento en que el operario mira la fila y decide: el espejo que este
            // teléfono leyó al abrir puede ser de hace horas, y la planta escribe desde otros teléfonos. Se lee
            // el día y el espejo juntos, antes de que el polling tenga su primer turno.
            // La integración se relee en el mismo viaje: el operario puede venir de Administración, donde
            // acaba de guardar su senha, y la copia con la que el view model nació no lo sabe.
            viewModelScope.launch {
                freshAeroSettings()
                refreshDayAndMirror(state.value.date)
            }
            if (pollingJob == null || pollingJob?.isActive != true) {
                startPolling()
            }
        } else {
            pollingJob?.cancel()
            pollingJob = null
        }
    }

    private fun startPolling() {
        pollingJob?.cancel()
        pollingJob = viewModelScope.launch {
            while (isActive) {
                delay(POLL_INTERVAL_MS)
                val currentState = _state.value
                val isEditing = currentState.editingLaunchId != null
                val isSubmitting = currentState.isSubmitting
                val isToday = currentState.date == saopauloToday()
                if (shouldPollMassas(isScreenActive, isEditing, isSubmitting, isToday)) {
                    refreshDayAndMirror(currentState.date)
                }
            }
        }
    }

    fun loadDay(date: String) {
        val isToday = date == saopauloToday()
        val isReadOnly = !isToday
        // La fecha es el token del espejo: la misma fecha es la misma mañana y su espejo ya leído sigue
        // sirviendo; otra fecha no, porque un asiento de ayer dibujado sobre hoy se lee como de esta mañana.
        val keepsMirror = date == state.value.date
        if (isReadOnly) {
            pollingJob?.cancel()
            pollingJob = null
        } else if (isScreenActive && (pollingJob == null || pollingJob?.isActive != true)) {
            startPolling()
        }
        viewModelScope.launch {
            _state.value = _state.value.copy(
                isLoading = true,
                errorMessage = null,
                date = date,
                isReadOnly = isReadOnly,
                editingLaunchId = null,
                editingBoxes = "",
                deleteConfirmLaunchId = null,
                // The boxes typed for the previous day are not this day's: carrying them over would let a
                // closed day look launchable, and an open one launch what the operator meant for yesterday.
                quantities = emptyMap(),
                showConfirmLaunchDialog = false,
                // Recargar la misma fecha no tira el espejo que ya estaba: la lectura que sigue puede no llegar
                // y la pantalla se quedaría sin asientos, ofreciendo Editar para lo que la planta ya registró.
                aeroMirror = if (keepsMirror) state.value.aeroMirror else emptyList(),
                aeroSyncedAt = aeroSettingsStore.syncedAt(date),
            )
            val loaded = refreshDayAndMirror(date)
            // La carga sí dice cuando no trajo nada; el polling no, porque un turno sin respuesta no es una
            // pantalla sin datos y el aviso quedaría encendido cada quince segundos.
            if (state.value.date == date) {
                _state.value = _state.value.copy(
                    isLoading = false,
                    errorMessage = if (loaded) null else UiText.of(R.string.massas_error_load),
                )
            }
            // Una línea de auditoría que no llegó al backend se reintenta al abrir el día; el lanzamiento
            // nunca depende de este intento.
            aeroDispatcher.flushAudit()
            // Con el espejo del día ya leído, la cola sabe qué quedó pendiente en un turno anterior y puede
            // preguntar por lo que la planta todavía no tiene. Va después del espejo a propósito: la guarda de
            // un asiento ya registrado se lee de ahí y no del reloj del teléfono.
            flushPendingQueue()
            refreshQueuedCount()
        }
    }

    fun refresh() {
        loadDay(state.value.date)
    }

    private suspend fun silentRefresh() {
        refreshDayAndMirror(state.value.date)
    }

    /**
     * Reads the day and the plant's mirror together, as one answer.
     *
     * They are two different reads and the screen needs both: the day is what this phone launched, the mirror is
     * what the plant has registered, and a row's state is the question of whether those two agree. Refreshing
     * only the day -- what the polling used to do -- left the mirror at the reading of the morning, so a launch
     * whose seat already existed in the ERP kept offering Editar.
     *
     * The date is the token, like in [refreshMirror]: an answer for a day that is no longer on screen is dropped.
     * A read that answers nothing keeps what is already drawn, because "the network did not answer" and "the
     * plant has nothing" are different sentences and only one of them is about the plant.
     */
    private suspend fun refreshDayAndMirror(date: String): Boolean {
        val result = repository.day(date)
        if (state.value.date != date) return false
        // Only the day and the mirror: `errorMessage` belongs to whatever the operator just tried, and a poll
        // that clears it every fifteen seconds would erase the reason a launch was refused.
        if (result != null) {
            _state.value = _state.value.copy(dayView = result)
        }
        // Always, and regardless of this phone's ERP credentials: the day the plant lived is already in
        // Trindade's database, and opening it is a read of that, not a trip to the factory.
        refreshMirror(date)
        return result != null
    }

    fun onQuantityChange(productCode: String, value: String) {
        if (state.value.isReadOnly) return
        val filtered = value.filter { it in '0'..'9' }
        val newQuantities = _state.value.quantities.toMutableMap()
        if (filtered.isEmpty() || filtered == "0") {
            newQuantities.remove(productCode)
        } else {
            newQuantities[productCode] = filtered
        }
        _state.value = _state.value.copy(quantities = newQuantities, noticeMessage = null)
    }

    fun clearQuantities() {
        _state.value = _state.value.copy(quantities = emptyMap(), noticeMessage = null)
    }

    /**
     * Turns a refusal into the sentence the operator reads.
     *
     * The code decides when this build knows it, whatever language the sentence arrived in; otherwise the
     * server's own text stands, and the status code is the last resort for a body nobody could read.
     */
    private fun refusalMessage(
        result: MassasWriteResult.Refused,
        @StringRes fallbackRes: Int = R.string.massas_error_create_refused,
    ): UiText = when (result.errorCode) {
        "MASSAS_HISTORY_FROZEN" -> UiText.of(R.string.massas_error_history_frozen)
        "MASSAS_FORBIDDEN" -> UiText.of(R.string.massas_error_forbidden)
        "MASSAS_ALREADY_IMPORTED" -> UiText.of(R.string.massas_error_already_imported)
        "MASSAS_NOT_FOUND" -> UiText.of(R.string.massas_error_not_found)
        "MASSAS_RECONCILED" -> UiText.of(R.string.massas_error_reconciled)
        ErpLockOverride.LOCKED_CODE -> UiText.of(R.string.erp_locked_body)
        "MASSAS_INVALID_BOXES" -> UiText.of(R.string.massas_error_invalid_boxes)
        "MASSAS_FUTURE_DATE" -> UiText.of(R.string.massas_error_future_date)
        "MASSAS_OPERATOR_NOT_LINKED" -> UiText.of(R.string.massas_error_operator_not_linked)
        "MASSAS_OPERATOR_INACTIVE" -> UiText.of(R.string.massas_error_operator_inactive)
        else -> result.message
            ?.takeIf { it.isNotBlank() }
            ?.let { UiText.literal(it) }
            ?: UiText.of(fallbackRes, result.statusCode)
    }

    fun selectOperatorKey(operatorKey: String?) {
        _state.value = _state.value.copy(selectedOperatorKey = operatorKey)
    }

    fun selectProductCode(productCode: String?) {
        _state.value = _state.value.copy(selectedProductCode = productCode)
    }

    /**
     * The boxes on screen, with the name and the unit count the ERP needs.
     *
     * The catalogue is asked first and the built-in standard second: a product that disappeared from the API
     * yesterday still has a box size today, and a launch that divided by an invented one would post the wrong
     * quantity to the plant.
     */
    private fun confirmItems(quantities: Map<String, String>): List<MassaConfirmItem> {
        val dayProducts = _state.value.dayView?.products?.associateBy { it.code } ?: emptyMap()
        val standardMap = STANDARD_MASSAS.associateBy { it.code }
        return quantities.mapNotNull { (code, boxStr) ->
            val boxes = boxStr.toIntOrNull()
            if (boxes != null && boxes > 0) {
                val name = dayProducts[code]?.name ?: standardMap[code]?.name
                val unitsPerBox = dayProducts[code]?.unitsPerBox ?: standardMap[code]?.unitsPerBox ?: 10
                MassaConfirmItem(
                    productCode = code,
                    productName = name,
                    boxes = boxes,
                    units = boxes * unitsPerBox,
                )
            } else {
                null
            }
        }.sortedBy { it.productCode }
    }

    fun requestLaunchConfirmation() {
        if (state.value.isReadOnly) return
        val items = confirmItems(_state.value.quantities)
        if (items.isEmpty()) return
        _state.value = _state.value.copy(
            showConfirmLaunchDialog = true,
            confirmItems = items,
        )
    }

    fun dismissConfirmLaunch() {
        _state.value = _state.value.copy(
            showConfirmLaunchDialog = false,
            confirmItems = emptyList(),
        )
    }

    /**
     * El viaje al ERP en curso, para que el operario pueda abandonarlo.
     *
     * Cancelarlo no pierde nada: el lanzamiento ya está guardado en Trindade y su pendiente en la cola. Lo que se
     * abandona es la espera, no el registro.
     */
    private var erpTripJob: Job? = null

    /** Abandona la espera del ERP sin tocar el lanzamiento ni la cola. */
    fun cancelErpWait() {
        erpTripJob?.cancel()
    }

    fun confirmLaunch() {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        val items = _state.value.confirmItems
        if (items.isEmpty()) return
        val apiItems = items.map { CreateMassasLaunchItem(it.productCode, it.boxes) }
        // Guarda síncrona: el segundo toque no espera a que la corrutina marque isSubmitting.
        _state.value = _state.value.copy(
            isSubmitting = true,
            showConfirmLaunchDialog = false,
            confirmItems = emptyList(),
            errorMessage = null,
            noticeMessage = null,
        )
        val job = viewModelScope.launch {
            try {
            when (val result = repository.createLaunch(state.value.date, apiItems)) {
                is MassasWriteResult.Saved -> {
                    _state.value = _state.value.copy(
                        dayView = result.view,
                        quantities = emptyMap(),
                        // Capa 3: lo que ya es verdad -- quedó guardado -- se dice antes de esperar al ERP, para que
                        // el operario no confunda «todavía no llegó al ERP» con «no se guardó».
                        resultDialogMessage = UiText.of(R.string.massas_saved_sending_to_erp),
                        resultDialogIsSuccess = true,
                        launchJustStored = true,
                    )
                    // El estado dura hasta que el lote termina de viajar: liberarlo con la escritura local
                    // hecha dejaba la pantalla aceptando un segundo toque con las mismas cajas en vuelo.
                    // El viaje tiene tiempo máximo: un host colgado sin cerrar la conexión dejaba el botón
                    // deshabilitado para siempre y el lanzamiento sin veredicto. El `finally` de afuera libera la
                    // pantalla pase lo que pase, y el pendiente ya quedó en la cola antes de salir.
                    // Capa 1 y 2: el reloj vive lo que vive este viaje. La pantalla lo lee desde el estado y a los
                    // quince segundos ofrece abandonar; el reloj se apaga solo al salir del bloque.
                    _state.value = _state.value.copy(erpWaitSeconds = 0)
                    val clock = launch {
                        erpProgressSeconds().collect { seconds ->
                            if (state.value.isSubmitting) {
                                _state.value = _state.value.copy(erpWaitSeconds = seconds)
                            }
                        }
                    }
                    try {
                        erpDispatchMutex.withLock {
                            when (withErpTimeout(erpBatchTimeoutMs(result.created.size)) { dispatchToErp(result.created, items) }) {
                                is com.trindade.app.aero.ErpTrip.Done -> Unit
                                com.trindade.app.aero.ErpTrip.TimedOut -> {
                                    refreshQueuedCount()
                                    _state.value = _state.value.copy(
                                        resultDialogMessage = UiText.of(R.string.erp_uncertain_verify_first),
                                        resultDialogIsSuccess = false,
                                    )
                                }
                                is com.trindade.app.aero.ErpTrip.Failed -> {
                                    refreshQueuedCount()
                                    _state.value = _state.value.copy(
                                        resultDialogMessage = UiText.of(R.string.massas_error_offline),
                                        resultDialogIsSuccess = false,
                                    )
                                }
                            }
                        }
                    } catch (cancelled: CancellationException) {
                        // Abandonar la espera no es un fallo: el lanzamiento está guardado y en la cola.
                        _state.value = _state.value.copy(
                            resultDialogMessage = UiText.of(R.string.massas_erp_wait_cancelled),
                            resultDialogIsSuccess = false,
                        )
                        throw cancelled
                    } finally {
                        // El reloj emite mientras se lo colecte, y no tiene final propio: sin cancelarlo acá seguiría
                        // contando después del viaje. Además de la fuga, dejaba esperando a cualquier test del
                        // ViewModel, porque una corrutina infinita en `viewModelScope` no termina nunca.
                        clock.cancel()
                        _state.value = _state.value.copy(erpWaitSeconds = null)
                    }
                }
                is MassasWriteResult.Refused -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        resultDialogMessage = refusalMessage(result),
                        resultDialogIsSuccess = false,
                    )
                }
                is MassasWriteResult.Unreachable -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        resultDialogMessage = UiText.of(R.string.massas_error_offline),
                        resultDialogIsSuccess = false,
                    )
                }
            }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                _state.value = _state.value.copy(
                    resultDialogMessage = UiText.of(R.string.massas_error_offline),
                    resultDialogIsSuccess = false,
                )
            } finally {
                erpTripJob = null
                _state.value = _state.value.copy(isSubmitting = false)
            }
        }
        erpTripJob = job
    }

    /**
     * Sends the rows that were just stored to the plant.
     *
     * Called after the local write has already succeeded and never instead of it: a phone that loses the
     * factory Wi-Fi still records the launch, and the row stays `pending` until someone sends it again from
     * the table. The dialog is already on screen for the save, so this replaces its sentence with the one the
     * whole batch earned rather than opening a second window over it.
     */
    /** Marca inciertos los items encolados de estos lanzamientos: verificar antes de reenviar. */
    private fun markQueueUncertain(launchIds: Collection<Int>) {
        val queue = aeroQueueStore.read() ?: return
        aeroQueueStore.write(
            queue.copy(
                items = queue.items.map { item ->
                    if (item.launchIds.any { it in launchIds }) item.copy(uncertain = true) else item
                },
            ),
        )
        refreshQueuedCount()
    }

    private fun queueUncertain(launchIds: Collection<Int>): Boolean =
        aeroQueueStore.read()?.items?.any { it.uncertain && it.launchIds.any { id -> id in launchIds } } == true

    private suspend fun dispatchToErp(created: List<MassaIndividualLaunch>, items: List<MassaConfirmItem>) {
        val settings = freshAeroSettings()
        if (created.isEmpty()) return
        if (!settings.ready) {
            // The rows are stored and the dialog has already said so; what it must not leave unsaid is that the
            // company never saw them. A launch that stayed on the phone looked exactly like one the ERP took.
            // Y el log lo anota: este camino no pasa por el despachador, así que sin esta línea el lote que se
            // quedó en el teléfono no dejaba rastro ninguno, a diferencia del sync, que sí escribe el suyo.
            aeroDispatcher.logNotConfigured(created.map { it.id })
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_aero_dispatch_local_only),
                resultDialogIsSuccess = false,
            )
            return
        }

        val unitsByCode = items.associate { it.productCode to it.units }
        val namesByCode = items.associate { it.productCode to it.productName }
        var sent = 0
        // The batch keeps the first failure instead of counting kinds: the dialog says the rest of the answer,
        // and one sentence about the network is worth more than a tally of codes nobody asked for.
        var firstFailure: AeroFailure? = null
        // La cola se lee una vez y se escribe con cada envío: releerla por fila convertiría una lista de cuatro
        // productos en cuatro lecturas de preferencias, y la última escribiría encima de lo que la anterior
        // acababa de liquidar.
        var queueSnapshot = aeroQueueStore.read()
            ?: AeroQueue(createdAt = System.currentTimeMillis(), date = state.value.date)

        val requests = created.map { launch ->
            AeroDispatchRequest(
                launchId = launch.id,
                productCode = launch.productCode,
                productName = namesByCode[launch.productCode] ?: launch.productCode,
                // The row carries units already; the confirm items carry units too, and the fallback keeps
                // a row whose product vanished from the catalogue from dividing by an unknown box size.
                units = (unitsByCode[launch.productCode] ?: launch.units).toDouble(),
                date = state.value.date,
                // Each row of the batch is signed by the worker who typed it, from the row the server just
                // created. Without this the whole batch leaves as the phone's configured user, and the plant
                // credits one person for everybody's work.
                operatorName = launch.displayName.ifBlank { launch.username },
                ownerUserId = launch.userId,
            )
        }
        // Persist the entire batch before starting HTTP calls so any timeout or crash keeps unsent rows queued.
        for (request in requests) {
            queueSnapshot = queueSnapshot.enqueue(queueItemFor(request))
        }
        aeroQueueStore.write(queueSnapshot)
        refreshQueuedCount()

        // Un solo viaje agrupado: launchGroups por producto/fecha/dueño, viajes de hasta 8 grupos
        // con previousAttemptId encadenado y payloads del servidor verbatim. Sin plan no se escribe.
        readInFlight = true
        val batch = try {
            aeroDispatcher.dispatchBatch(settings, requests) { sentIds, refusedIds ->
                queueSnapshot = queueSnapshot.settle(sentIds + refusedIds)
                aeroQueueStore.write(queueSnapshot)
            }
        } catch (cancelled: CancellationException) {
            // Timeout/cancelación con viaje en vuelo: lo no liquidado queda incierto, no reenviable a ciegas.
            markQueueUncertain(requests.map { it.launchId })
            throw cancelled
        } finally {
            readInFlight = false
        }
        for (request in requests) {
            when (val outcome = batch.results[request.launchId]) {
                is AeroDispatchOutcome.Sent -> {
                    sent++
                    dispatchedLaunchIds += request.launchId
                    queueSnapshot = queueSnapshot.settle(listOf(request.launchId))
                }
                is AeroDispatchOutcome.Failed -> {
                    if (firstFailure == null) firstFailure = outcome.failure
                    if (outcome.failure.code == AeroFailureCode.DISPATCH_REFUSED) {
                        queueSnapshot = queueSnapshot.settle(listOf(request.launchId))
                    } else {
                        // El pendiente recuerda el attempt/read-attempt del plan que lo intentó.
                        queueSnapshot = queueSnapshot.copy(
                            items = queueSnapshot.items.map { item ->
                                if (request.launchId in item.launchIds) {
                                    item.copy(
                                        attemptId = outcome.attemptId ?: item.attemptId,
                                        readAttemptId = outcome.readAttemptId ?: item.readAttemptId,
                                        uncertain = outcome.uncertain || item.uncertain,
                                    )
                                } else {
                                    item
                                }
                            },
                        )
                    }
                }
                null -> Unit
            }
        }
        _state.value = _state.value.copy(dispatchedLaunchIds = dispatchedLaunchIds.toSet())
        aeroQueueStore.write(queueSnapshot)
        // Lo que quedó en la cola después del lote es lo que el botón de reintento tiene para ofrecer.
        refreshQueuedCount()

        // One answer for the batch, not one per row: the dialog is already open, and three outcomes replacing
        // each other would leave the operator reading whichever arrived last.
        val failed = created.size - sent
        val answer = when {
            firstFailure == null -> UiText.of(R.string.massas_aero_batch_sent, sent)
            // Nothing arrived: the reason is the whole answer, and it is the same sentence the single-row send
            // produces for the same network problem.
            sent == 0 -> firstFailure!!.describe()
            else -> UiText.of(R.string.massas_aero_batch_partial, sent, created.size, failed)
        }
        _state.value = _state.value.copy(
            resultDialogMessage = answer,
            resultDialogIsSuccess = failed == 0,
        )
        if (failed > 0) {
            _state.value = _state.value.copy(noticeMessage = UiText.of(R.string.massas_aero_pending_hint, failed))
        }
        val refreshed = repository.day(state.value.date)
        if (refreshed != null) _state.value = _state.value.copy(dayView = refreshed)

        // La auto-lectura ya viajó con el read-attempt del plan; no hay segunda lectura. Un fallo
        // de lectura no cambia el veredicto de escritura: se dice aparte y queda Verificar.
        when (val autoRead = batch.autoRead) {
            is AeroAutoReadOutcome.Done -> {
                aeroSettingsStore.markSynced(state.value.date, nowLabel())
                refreshMirror(state.value.date)
                val day = repository.day(state.value.date)
                if (day != null) _state.value = _state.value.copy(dayView = day)
            }
            is AeroAutoReadOutcome.Failed ->
                _state.value = _state.value.copy(noticeMessage = autoRead.failure.describe())
            AeroAutoReadOutcome.NotAttempted -> Unit
        }
    }

    /**
     * Reads the plant's day and stores it on the backend, without touching the verdict dialog.
     *
     * Returns null when nothing was attempted: another read is in flight, or this device holds no credentials.
     * The caller decides how to tell a failure, because the button replaces the dialog and the automatic path
     * must leave it alone.
     */
    private suspend fun readAeroDay(date: String, includeExits: Boolean = false): AeroSyncOutcome? {
        if (readInFlight) return null
        val settings = freshAeroSettings()
        if (!settings.ready) return null
        readInFlight = true
        return try {
            val outcome = aeroDispatcher.syncDay(settings, date, includeExits = includeExits)
            if (outcome is AeroSyncOutcome.Synced) {
                // El backend guardó el día: la hora del teléfono y el espejo recién guardado son la prueba.
                aeroSettingsStore.markSynced(date, nowLabel())
                refreshMirror(date)
                if (state.value.date == date) {
                    _state.value = _state.value.copy(aeroSyncedAt = nowLabel())
                }
            }
            outcome
        } finally {
            readInFlight = false
        }
    }

    /** Reads the plant's day and stores it on the backend, then reloads what was stored. */
    fun syncAeroDay() {
        val current = state.value
        // Un día cerrado no se sincroniza: el servidor lo rechaza y el espejo de ayer no se toca. La pantalla ya no
        // ofrece la acción en el pasado; esto es la misma regla del lado que escribe, por si alguna superficie la
        // ofreciera igual.
        if (current.isReadOnly) return
        if (current.isSyncingAero || readInFlight) {
            // El botón se puede pulsar mientras una lectura está en vuelo: sin esta línea la pulsación no dejaba
            // rastro y parecía que la aplicación no respondía.
            _state.value = _state.value.copy(
                noticeMessage = UiText.of(R.string.erp_sync_in_progress),
            )
            return
        }
        viewModelScope.launch {
            // The bridge has no settings yet: the press is what says so, because a disabled button over a
            // sentence nobody has read is the same experience as a button that does nothing. The question is
            // asked of the store and not of the state: the copy the state holds is from when this view model
            // was born, and the operator may have configured the integration a minute ago, in this same app.
            if (!freshAeroSettings().ready) {
                _state.value = _state.value.copy(
                    resultDialogMessage = UiText.of(R.string.massas_aero_not_configured),
                    resultDialogIsSuccess = false,
                )
                return@launch
            }
            _state.value = _state.value.copy(
                isSyncingAero = true,
                // The answer of the last press is a dialog the operator has already closed or is about to:
                // a new press replaces it instead of leaving the previous outcome behind the running spinner.
                resultDialogMessage = null,
                resultDialogIsSuccess = false,
                errorMessage = null,
                noticeMessage = null,
            )
            when (val outcome = readAeroDay(current.date)) {
                is AeroSyncOutcome.Synced -> {
                    _state.value = _state.value.copy(
                        isSyncingAero = false,
                        resultDialogMessage = UiText.of(R.string.massas_aero_sync_done, outcome.saved.saved),
                        resultDialogIsSuccess = true,
                    )
                }
                is AeroSyncOutcome.Failed -> {
                    // The previous snapshot stands, and the reason is the shared sentence for it: no plant
                    // Wi-Fi, the host not answering, or the ERP refusing all read the same here as anywhere.
                    _state.value = _state.value.copy(
                        isSyncingAero = false,
                        resultDialogMessage = outcome.failure.describe(),
                        resultDialogIsSuccess = false,
                    )
                }
                // Otra lectura estaba en vuelo: la prensa no tiene una segunda respuesta que dar.
                null -> _state.value = _state.value.copy(isSyncingAero = false)
            }
        }
    }

    /**
     * Resends one pending row to the plant.
     *
     * The row already exists locally; what is at stake is only whether it becomes reconciled. The day is
     * reloaded afterwards because the state lives in the ERP, not in this table.
     */
    fun verifyLaunch(row: MassasUnifiedRow) {
        val current = state.value
        val id = row.launchIds.singleOrNull()
        // Toda guarda contesta. Antes, una fila que no cumplía las condiciones volvía en silencio y el toque
        // parecía ignorado; y el desenlace, cuando llegaba, se pintaba en la tarjeta genérica con su «✓ »,
        // dijera lo que dijera. La verificación es una pregunta con respuesta -- está o no está -- y su sitio
        // es el diálogo de resultado, con su tono: como hace Salida con la suya.
        if (id == null || current.isReadOnly || current.date != saopauloToday() || row.state != MassasRowState.PENDING_ERP) {
            _state.value = current.copy(
                resultDialogMessage = UiText.of(R.string.erp_verify_unavailable),
                resultDialogIsSuccess = false,
            )
            return
        }
        if (readInFlight || current.verifyingLaunchIds.isNotEmpty()) {
            _state.value = current.copy(noticeMessage = UiText.of(R.string.erp_sync_in_progress))
            return
        }
        _state.value = current.copy(verifyingLaunchIds = setOf(id), verifiedMissingLaunchIds = current.verifiedMissingLaunchIds - id)
        viewModelScope.launch {
            try {
                when (val outcome = readAeroDay(current.date, includeExits = true)) {
                    is AeroSyncOutcome.Synced -> {
                        val day = repository.day(current.date)
                        val mirror = repository.storedAeroMovements(current.date)
                        if (day == null || mirror == null) {
                            _state.value = state.value.copy(
                                resultDialogMessage = AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE).describe(),
                                resultDialogIsSuccess = false,
                            )
                        } else if (state.value.date == current.date) {
                            _state.value = state.value.copy(dayView = day, aeroMirror = mirror.movements.map { it.toLogic() })
                            if (state.value.unifiedRows.any { id in it.launchIds && it.state == MassasRowState.PENDING_ERP && it.erpDispatchState == null }) {
                                _state.value = state.value.copy(
                                    verifiedMissingLaunchIds = state.value.verifiedMissingLaunchIds + id,
                                    resultDialogMessage = UiText.of(R.string.massas_erp_verify_missing),
                                    resultDialogIsSuccess = false,
                                )
                            } else if (state.value.unifiedRows.any { id in it.launchIds && it.state == MassasRowState.PENDING_ERP }) {
                                // Hay un envío en curso para este lanzamiento (despacho ya reclamado): no se puede dar
                                // por ausente -- eso habilitaría un reenvío a ciegas -- ni por registrado. La verificación
                                // contesta que hay un envío en curso, la misma respuesta de la guarda de lectura en
                                // vuelo, y no lo marca verificado-ausente.
                                _state.value = state.value.copy(noticeMessage = UiText.of(R.string.erp_sync_in_progress))
                            } else {
                                _state.value = state.value.copy(
                                    resultDialogMessage = UiText.of(R.string.massas_erp_verify_found),
                                    resultDialogIsSuccess = true,
                                )
                            }
                        }
                    }
                    is AeroSyncOutcome.Failed -> _state.value = state.value.copy(
                        resultDialogMessage = outcome.failure.describe(),
                        resultDialogIsSuccess = false,
                    )
                    null -> _state.value = state.value.copy(
                        resultDialogMessage = if (!state.value.aeroSettings.ready) AeroFailure.notConfigured.describe() else UiText.of(R.string.erp_sync_in_progress),
                        resultDialogIsSuccess = false,
                    )
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value = state.value.copy(
                    resultDialogMessage = AeroFailure(AeroFailureCode.SNAPSHOT_BACKEND_UNREACHABLE).describe(),
                    resultDialogIsSuccess = false,
                )
            } finally {
                _state.value = state.value.copy(verifyingLaunchIds = emptySet())
            }
        }
    }

    fun sendPendingLaunch(row: MassasUnifiedRow) {
        viewModelScope.launch { sendPendingLaunchFresh(row) }
    }

    /**
     * El envío de una fila, empezando por la credencial que el almacén guarda ahora.
     *
     * Este es el camino que el incidente dejó en evidencia: la fila se manda desde la misma app que quedó
     * abierta mientras la senha se configuraba en Administración, y leer la fotografía del estado volvía a
     * contestar «no configurado» hasta que el proceso moría. La pregunta se hace al almacén en este toque, y
     * el resto del camino -- la verdad local, el permiso, el turno de salida -- es el de siempre.
     */
    private suspend fun sendPendingLaunchFresh(row: MassasUnifiedRow) {
        val settings = freshAeroSettings()
        if (!settings.ready) {
            // El mismo rastro que el lote: un «Enviar» detenido por no configurado también es un hecho del log.
            aeroDispatcher.logNotConfigured(row.launchIds)
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_aero_not_configured),
                resultDialogIsSuccess = false,
            )
            return
        }
        val launch = state.value.dayView?.launches?.firstOrNull { it.id in row.launchIds }
        if (launch == null) {
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_aero_launch_missing),
                resultDialogIsSuccess = false,
            )
            return
        }
        // La planta ya tiene este asiento. Volver a mandarlo es la forma más fácil de duplicar una caja, y la
        // fila no debería haber ofrecido el botón: si llegó acá es porque el espejo cambió entre el toque y la
        // respuesta, y lo que se contesta es que ya está, no un error de red.
        if (launch.id in reconciledLaunchIds(state.value.unifiedRows) || (launch.id in dispatchedLaunchIds && launch.id !in state.value.verifiedMissingLaunchIds)) {
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_error_reconciled),
                resultDialogIsSuccess = false,
            )
            return
        }

        // El permiso se pregunta después de la verdad local: una fila ya conciliada contesta eso, no quién mira.
        if (!mayManagePending(row)) return
        if ((row.erpDispatchState != null || queueUncertain(row.launchIds)) && row.launchIds.none { it in state.value.verifiedMissingLaunchIds }) {
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.erp_uncertain_verify_first),
                resultDialogIsSuccess = false,
            )
            return
        }

        synchronized(rowSendLock) {
            if (state.value.isReadOnly || state.value.date != saopauloToday() || row.launchIds.any { it in state.value.verifyingLaunchIds || it in state.value.sendingLaunchIds || (it in state.value.dispatchedLaunchIds && it !in state.value.verifiedMissingLaunchIds) }) return
            _state.value = _state.value.copy(sendingLaunchIds = state.value.sendingLaunchIds + row.launchIds)
        }
        viewModelScope.launch {
            try {
                erpDispatchMutex.withLock { sendPendingRow(row, launch, settings) }
            } finally {
                synchronized(rowSendLock) {
                    _state.value = _state.value.copy(sendingLaunchIds = state.value.sendingLaunchIds - row.launchIds.toSet())
                }
            }
        }
    }

    /**
     * El viaje de una fila pendiente, ya dentro del turno de salida.
     *
     * Separado para que el mutex cubra el viaje completo sin envolver el cuerpo en un bloque: la cola se
     * lee, se encola el pendiente, se despacha y se liquida como una sola operación.
     */
    private suspend fun sendPendingRow(
        row: MassasUnifiedRow,
        launch: MassaIndividualLaunch,
        settings: AeroSettings,
    ) {
        _state.value = _state.value.copy(noticeMessage = null, errorMessage = null)
        // La fila se revalida dentro del turno: entre el toque y este punto pudo terminar el envío que
        // estaba en vuelo, y repetirlo es exactamente la caja duplicada que esta salida serializada evita.
        if (launch.id in reconciledLaunchIds(state.value.unifiedRows) || (launch.id in dispatchedLaunchIds && launch.id !in state.value.verifiedMissingLaunchIds)) {
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_error_reconciled),
                resultDialogIsSuccess = false,
            )
            return
        }
        val request = AeroDispatchRequest(
            launchId = launch.id,
            productCode = launch.productCode,
            productName = row.productName,
            units = row.units.toDouble(),
            date = state.value.date,
            // Si la fila no dice de quién es, se usa la cuenta de esta sesión: la cola necesita un dueño para
            // que otra tablet no despache este trabajo.
            ownerUserId = row.ownerUserId ?: state.value.currentUser?.id,
            // The row carries who the launch belongs to; the launch answers it when the owner is a
            // resolved account. Either way `ENT_USU` names the operator and not the phone's user.
            operatorName = row.operatorName.ifBlank { launch.displayName.ifBlank { launch.username } },
        )
        // El reintento de una fila pasa por la misma cola que el lote: si se cae la conexión a mitad del
        // viaje, el pendiente ya está guardado y la próxima apertura del día lo vuelve a intentar.
        var queue = aeroQueueStore.read()
            ?: AeroQueue(createdAt = System.currentTimeMillis(), date = request.date)
        queue = queue.enqueue(queueItemFor(request))
        aeroQueueStore.write(queue)

        readInFlight = true
        val outcome = try {
            aeroDispatcher.dispatch(settings, request)
        } catch (cancelled: CancellationException) {
            markQueueUncertain(listOf(request.launchId))
            throw cancelled
        } finally {
            readInFlight = false
        }
        when (outcome) {
            is AeroDispatchOutcome.Sent -> {
                dispatchedLaunchIds += request.launchId
                _state.value = _state.value.copy(dispatchedLaunchIds = dispatchedLaunchIds.toSet(), verifiedMissingLaunchIds = state.value.verifiedMissingLaunchIds - request.launchId)
                aeroQueueStore.write(queue.settle(listOf(request.launchId)))
                // La auto-lectura del plan ya buscó el asiento; sin segunda lectura.
                val failure = (outcome.autoRead as? AeroAutoReadOutcome.Failed)?.failure
                if (outcome.autoRead is AeroAutoReadOutcome.Done) {
                    aeroSettingsStore.markSynced(state.value.date, nowLabel())
                    refreshMirror(state.value.date)
                    val day = repository.day(state.value.date)
                    if (day != null) _state.value = _state.value.copy(dayView = day)
                }
                _state.value = _state.value.copy(
                    resultDialogMessage = failure?.describe() ?: UiText.of(R.string.massas_aero_sent),
                    resultDialogIsSuccess = failure == null,
                )
            }
            is AeroDispatchOutcome.Failed -> {
                if (outcome.failure.code == AeroFailureCode.DISPATCH_REFUSED) {
                    aeroQueueStore.write(queue.settle(listOf(request.launchId)))
                } else {
                    aeroQueueStore.write(
                        queue.copy(
                            items = queue.items.map { item ->
                                if (request.launchId in item.launchIds) {
                                    item.copy(
                                        attemptId = outcome.attemptId ?: item.attemptId,
                                        readAttemptId = outcome.readAttemptId ?: item.readAttemptId,
                                        uncertain = outcome.uncertain || item.uncertain,
                                    )
                                } else {
                                    item
                                }
                            },
                        ),
                    )
                }
                _state.value = _state.value.copy(
                    resultDialogMessage = if (outcome.failure.detail == "not-owner" && outcome.failure.code == AeroFailureCode.DISPATCH_REFUSED)
                        UiText.of(R.string.massas_error_not_owner) else outcome.failure.describe(),
                    resultDialogIsSuccess = false,
                )
            }
        }
        refreshQueuedCount()
    }

    // ---- La cola de lo que la planta todavía no tiene (T23) ----

    /**
     * Deja en el registro la cola que se descartó, con el motivo y los asientos que llevaba.
     *
     * El evento es `queue_rejected`, el mismo que el día cerrado usa: quien diagnostica filtra por evento y
     * lee el código para saber si fue un día que ya pasó, una cola vencida o un blob que este build no pudo
     * leer. Sin esta línea, el teléfono olvidaba trabajo y nadie podía enterarse.
     */
    private suspend fun logRejectedQueue(read: AeroQueueRead.Rejected) {
        val code = when (read.reason) {
            AeroQueueRejection.EXPIRED -> AERO_QUEUE_EXPIRED_CODE
            AeroQueueRejection.MALFORMED -> AERO_QUEUE_MALFORMED_CODE
        }
        aeroDispatcher.logQueueRejected(
            date = read.date ?: state.value.date,
            launchIds = read.items.flatMap { it.launchIds },
            code = code,
        )
    }

    /**
     * El pendiente de un envío, con la forma con la que se guarda.
     *
     * Se encola *antes* de despachar y no después de fallar: si el teléfono se queda sin batería justo cuando
     * la petición salía, nadie sabe si el ERP la tomó, y una entrada guardada de más se descarta sola cuando el
     * espejo muestra el asiento conciliado. Una entrada guardada de menos es una caja que la fábrica nunca ve.
     */
    private fun queueItemFor(request: AeroDispatchRequest): AeroQueueItem = AeroQueueItem(
        uncertain = false,
        productCode = request.productCode,
        productName = request.productName,
        quantity = request.units,
        operatorName = request.operatorName,
        launchIds = listOf(request.launchId),
        date = request.date,
        ownerUserId = request.ownerUserId,
    )

    /**
     * Vacía lo que quedó pendiente de un turno anterior.
     *
     * Corre al abrir el día, cuando el espejo ya se leyó: un asiento que la planta tiene se saca de la cola sin
     * volver a mandarlo, que es la mitad del problema del doble asiento. Lo que falla se queda guardado para la
     * próxima vez, y no se avisa: la pantalla ya muestra las filas pendientes, y una queja por una cola que se
     * reintenta sola en cada apertura sería una alarma que el operario no puede apagar.
     */
    private suspend fun flushPendingQueue() {
        // La cola comparte archivo con el lote y con el reintento de una fila: drenarla fuera del mutex
        // reenviaba lo que el lote tenía en vuelo y escribía encima de su liquidación.
        erpDispatchMutex.withLock { drainQueueLocked() }
    }

    /**
     * ¿Esta cuenta puede despachar el item de la cola? Dueño o Administrador.
     *
     * Un item sin dueño **no** se drena solo: es el de una versión anterior o el que el lote no supo a quién
     * atribuir, y tratarlo como «de todos» hacía que cualquier tablet mandara al ERP las cajas de otro operario
     * apenas abría el día. El dueño lo sigue pudiendo enviar a mano desde su fila.
     */
    private fun mayDrain(item: AeroQueueItem): Boolean {
        val viewer = state.value.currentUser ?: return true
        if (viewer.role == "Administrador") return true
        // Un item con dueño sólo lo drena su dueño. Uno sin dueño viene de una versión anterior: se compara el
        // operario que firma el asiento con la cuenta, así la tablet de un compañero no manda las cajas de otro.
        item.ownerUserId?.let { owner -> return viewer.id == owner }
        val signed = item.operatorName?.trim()?.uppercase().orEmpty()
        if (signed.isEmpty()) return false
        return signed == viewer.username.trim().uppercase() || signed == viewer.displayName.trim().uppercase()
    }

    /** El drenaje, ya dentro del turno de salida: se lee la cola, se despacha y se escribe como una unidad. */
    private suspend fun drainQueueLocked() {
        val settings = freshAeroSettings()
        if (!settings.ready) return
        // La cola se lee diciendo qué pasó con ella: una vencida o rota se descarta, pero deja su línea con
        // los lanzamientos que se pierden. Antes el store la borraba y devolvía null, que se leía como "no hay
        // nada pendiente" y mandaba la caja que la planta nunca vio al olvido sin rastro.
        val stored = when (val read = aeroQueueStore.readResult()) {
            is AeroQueueRead.Pending -> read.queue
            is AeroQueueRead.Rejected -> {
                logRejectedQueue(read)
                refreshQueuedCount()
                return
            }
            AeroQueueRead.Empty -> return
        }
        val today = saopauloToday()

        // Lo que la planta ya registró no se vuelve a mandar, y la única forma de saberlo es leer el día
        // antes de liquidar. Una lectura por apertura con pendientes de hoy, no una por fila; la cola de una
        // fecha que ya pasó no se lee porque no hay nada nuevo que la planta pueda decir de ella.
        if (stored.items.any { it.date == today }) readAeroDay(today)

        var queue = stored.settle(settledLaunchIds())

        // Un día cerrado no se reintenta: lo que quedó de una fecha que ya no es hoy se descarta aquí, con su
        // línea en el registro. Dejarlo en la cola sería reabrir el mismo 409 en cada apertura, y el operario
        // vería una fila pendiente que ningún toque puede vaciar.
        val closed = queue.items.filter { it.date != today }
        for (item in closed) {
            queue = queue.settle(item.launchIds)
            aeroDispatcher.logQueueRejected(item.date, item.launchIds, AERO_CLOSED_DAY_CODE)
        }

        if (queue.isEmpty) {
            aeroQueueStore.clear()
            refreshQueuedCount()
            return
        }

        var sent = 0
        // Toda la cola elegible en un batch agrupado: el dispatcher corta viajes de hasta 8 grupos
        // con previousAttemptId y se detiene ante incertidumbre. Un item de otra cuenta se queda
        // esperando a su dueño en vez de despacharse solo.
        val eligible = queue.items.filter {
            mayDrain(it) && (!it.uncertain || it.launchIds.any { id -> id in state.value.verifiedMissingLaunchIds })
        }
        val requests = eligible.flatMap { item ->
            item.launchIds.map { launchId ->
                AeroDispatchRequest(
                    launchId = launchId,
                    productCode = item.productCode,
                    productName = item.productName,
                    units = item.quantity,
                    date = item.date,
                    operatorName = item.operatorName,
                    ownerUserId = item.ownerUserId,
                )
            }
        }
        readInFlight = true
        val batch = try {
            if (requests.isEmpty()) null else aeroDispatcher.dispatchBatch(settings, requests)
        } catch (cancelled: CancellationException) {
            markQueueUncertain(requests.map { it.launchId })
            throw cancelled
        } finally {
            readInFlight = false
        }
        if (batch != null) {
            for (item in eligible) {
                val outcomes = item.launchIds.mapNotNull { batch.results[it] }
                when {
                    outcomes.isNotEmpty() && outcomes.all { it is AeroDispatchOutcome.Sent } -> {
                        sent += item.launchIds.size
                        dispatchedLaunchIds += item.launchIds
                        queue = queue.settle(item.launchIds)
                    }
                    outcomes.any {
                        it is AeroDispatchOutcome.Failed &&
                            it.failure.code == AeroFailureCode.DISPATCH_REFUSED
                    } -> queue = queue.settle(item.launchIds)
                    else -> {
                        val failed = outcomes.filterIsInstance<AeroDispatchOutcome.Failed>().firstOrNull()
                        if (failed != null) {
                            queue = queue.copy(
                                items = queue.items.map { queued ->
                                    if (queued.launchIds == item.launchIds) {
                                        queued.copy(
                                            attemptId = failed.attemptId ?: queued.attemptId,
                                            readAttemptId = failed.readAttemptId ?: queued.readAttemptId,
                                            uncertain = failed.uncertain || queued.uncertain,
                                        )
                                    } else {
                                        queued
                                    }
                                },
                            )
                        }
                    }
                }
            }
            _state.value = _state.value.copy(dispatchedLaunchIds = dispatchedLaunchIds.toSet())
        }
        aeroQueueStore.write(queue)

        if (sent > 0 && batch != null) {
            // La auto-lectura del plan ya confirmó el espejo; sin segunda lectura.
            val failure = (batch.autoRead as? AeroAutoReadOutcome.Failed)?.failure
            if (batch.autoRead is AeroAutoReadOutcome.Done) {
                aeroSettingsStore.markSynced(today, nowLabel())
                refreshMirror(today)
            }
            val settled = queue.settle(settledLaunchIds())
            if (settled.isEmpty) aeroQueueStore.clear() else aeroQueueStore.write(settled)
            _state.value = _state.value.copy(
                noticeMessage = failure?.describe() ?: UiText.of(R.string.massas_aero_sent),
            )
        }
        refreshQueuedCount()
    }

    /**
     * Records that this row is already loaded on the company tablet.
     *
     * Kept on the device on purpose: it is what the operator standing next to the tablet knows, and it is not
     * something the ERP can tell us. It silences the button for this device without touching the row.
     */

    /**
     * El permiso de operar una fila pendiente, comprobado también acá.
     *
     * La tabla esconde los botones de las filas ajenas, pero esconder no es autorizar: un toque que llegue igual
     * -- una composición vieja, un test, otra pantalla -- tiene que contestar lo mismo que la tabla, sin mandar
     * nada al ERP ni escribir el ack de otro operario.
     */
    private fun mayManagePending(row: MassasUnifiedRow): Boolean {
        val viewer = state.value.currentUser
        val allowed = ownsPendingRow(
            row = row,
            viewerId = viewer?.id,
            isAdmin = viewer?.role == "Administrador",
        )
        if (!allowed) {
            _state.value = _state.value.copy(
                resultDialogMessage = UiText.of(R.string.massas_error_not_owner),
                resultDialogIsSuccess = false,
            )
        }
        return allowed
    }



    /**
     * Sends what is still waiting in the queue, right now.
     *
     * The queue retries on its own when the day is opened, and that is the wrong moment for the operator who
     * has just walked back into the plant's Wi-Fi and is looking at a row that says pending. The answer is the
     * same one the open does, so there is no second set of rules.
     */
    fun retryPendingLaunches() {
        if (state.value.isSubmitting) return
        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            // Sin la integración, el drenado cortaba en silencio y el toque parecía ignorado: que conteste con
            // el mismo diálogo que el resto de los caminos dice cuando no hay acceso al ERP.
            if (!freshAeroSettings().ready) {
                _state.value = _state.value.copy(
                    isSubmitting = false,
                    resultDialogMessage = UiText.of(R.string.massas_aero_not_configured),
                    resultDialogIsSuccess = false,
                )
                return@launch
            }
            try {
                flushPendingQueue()
                val refreshed = repository.day(state.value.date)
                if (refreshed != null) _state.value = _state.value.copy(dayView = refreshed)
            } finally {
                _state.value = _state.value.copy(isSubmitting = false)
                refreshQueuedCount()
            }
        }
    }

    /**
     * Imports a seat the tablet recorded, as a launch of this app.
     *
     * Only whole boxes arrive here: [aeroImportPlan] returns null for a quantity that does not fit the
     * catalogue's box size, and the row would not have offered the action.
     */
    fun importErpSeat(row: MassasUnifiedRow) {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        val known = state.value.unifiedRows.firstOrNull { it.key == row.key } ?: return
        val seat = state.value.aeroMirror.firstOrNull { it.entLan in known.entLans } ?: return
        val plan = aeroImportPlanFor(row) ?: return

        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            // Solo identidad del asiento: el servidor deriva producto/cajas/operador del espejo
            // con procedencia y rechaza cualquier dato que lo contradiga.
            val result = repository.createLaunch(
                date = state.value.date,
                items = emptyList(),
                entLan = seat.entLan,
            )
            // The seat and the boxes travel to the log with the same values the request carried: an import
            // that failed is the row an operator will retry, and without the line nobody knows it was tried.
            suspend fun audit(error: String?) {
                aeroDispatcher.logImport(
                    date = state.value.date,
                    entLan = seat.entLan,
                    productCode = plan.productCode,
                    boxes = plan.boxes,
                    error = error,
                )
            }
            // Lo que la importación responde se dice en una ventana, no en un cartel dentro de la tabla: la fila
            // de la que salió el toque ya cambió de estado debajo, y un aviso en línea se lee como parte de la
            // tabla que se está mirando. Es el mismo patrón del lanzamiento y del panel.
            when (result) {
                is MassasWriteResult.Saved -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        dayView = result.view,
                        noticeMessage = null,
                        errorMessage = null,
                        resultDialogMessage = UiText.of(R.string.massas_aero_imported),
                        resultDialogIsSuccess = true,
                    )
                    audit(null)
                }
                is MassasWriteResult.Refused -> {
                    val isInactive = result.errorCode == "MASSAS_OPERATOR_INACTIVE"
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        errorMessage = null,
                        resultDialogMessage = refusalMessage(result, R.string.massas_error_create_refused),
                        resultDialogIsSuccess = false,
                        inactiveOperators = if (isInactive) _state.value.inactiveOperators + row.operatorName else _state.value.inactiveOperators,
                    )
                    audit(result.errorCode ?: "AERO_IMPORT_REFUSED")
                }
                is MassasWriteResult.Unreachable -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        errorMessage = null,
                        resultDialogMessage = UiText.of(R.string.massas_error_offline),
                        resultDialogIsSuccess = false,
                    )
                    audit("AERO_IMPORT_UNREACHABLE")
                }
            }
        }
    }

    /** The import plan for a row, rebuilt from the seat it came from. */
    private fun aeroImportPlanFor(row: MassasUnifiedRow): AeroImportPlan? {
        val products = state.value.dayView?.products.orEmpty().map {
            AeroImportProduct(code = it.code, name = it.name, unitsPerBox = it.unitsPerBox)
        }
        val seat = state.value.aeroMirror.firstOrNull { it.entLan in row.entLans } ?: return null
        return aeroImportPlan(seat, products)
    }

    /**
     * Creates an operator account from an unlinked ERP seat in 1 click (S16-S19).
     *
     * Derives the login without dots and the display name, assigns role 2 (Trabalhador), and sends
     * no password: the server generates the temporary one and returns it once, which the screen
     * shows in a single-use dialog so it can be handed to the operator. It refreshes the mirror
     * immediately so the row transforms into [ Importar ].
     */
    fun createOperatorFromSeat(row: MassasUnifiedRow) {
        if (state.value.isSubmitting) return
        val usersRepo = usersRepository ?: return
        val rawName = row.operatorName
        val username = deriveUsername(rawName)
        val displayName = deriveDisplayName(rawName)

        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            val result = usersRepo.create(
                CreateAdminUserRequest(
                    username = username,
                    displayName = displayName,
                    roleId = CreateAdminUserRequest.RoleId._2,
                ),
            )
            when (result) {
                is UserWriteResult.Saved -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        noticeMessage = UiText.of(R.string.massas_operator_created, displayName),
                        operatorTemporaryPassword = result.temporaryPassword,
                        operatorTemporaryUsername = result.user?.username ?: username,
                        operatorTemporaryDisplayName = displayName,
                    )
                    silentRefresh()
                    refreshMirror(state.value.date)
                }
                is UserWriteResult.Refused -> {
                    if (result.status == 409) {
                        _state.value = _state.value.copy(
                            isSubmitting = false,
                            errorMessage = UiText.of(R.string.massas_error_operator_inactive),
                            inactiveOperators = _state.value.inactiveOperators + rawName,
                        )
                    } else {
                        _state.value = _state.value.copy(
                            isSubmitting = false,
                            errorMessage = UiText.of(R.string.share_create_refused),
                        )
                    }
                }
                UserWriteResult.Unreachable -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        errorMessage = UiText.of(R.string.massas_error_offline),
                    )
                }
            }
        }
    }

    /** Cerrar el diálogo de la temporal la borra del estado: era de un solo uso. */
    fun dismissOperatorTemporaryPassword() {
        _state.value = _state.value.copy(
            operatorTemporaryPassword = null,
            operatorTemporaryUsername = null,
            operatorTemporaryDisplayName = null,
        )
    }

    /** The universal filter: an operator key, or empty for the whole plant. */
    fun setOperatorFilter(operatorKey: String) {
        _state.value = _state.value.copy(operatorFilter = operatorKey)
    }

    fun setUnifiedQuery(query: String) {
        _state.value = _state.value.copy(unifiedQuery = query)
    }

    /** Loads a stored day's mirror without touching the ERP. */
    fun reloadMirror(date: String) {
        viewModelScope.launch { refreshMirror(date) }
    }

    fun dismissResultDialog() {
        // La marca se consume al cerrar: la pantalla navega con [resultDialogFollowsLaunch] antes de esto, y un
        // diálogo posterior -- el de un reintento, por ejemplo -- no arrastra la navegación del anterior.
        _state.value = _state.value.copy(
            resultDialogMessage = null,
            resultDialogIsSuccess = false,
            launchJustStored = false,
            operatorTemporaryPassword = null,
            operatorTemporaryUsername = null,
            operatorTemporaryDisplayName = null,
        )
    }

    /**
     * Si el diálogo que se está cerrando es el de un lanzamiento.
     *
     * La pantalla lo usa para navegar al histórico, como la web: después de lanzar, el operario quiere ver su fila.
     * Un rechazo al enviar una fila que ya existía no es un lanzamiento y no tiene que moverlo de donde está.
     */
    fun resultDialogFollowsLaunch(): Boolean = _state.value.launchJustStored

    /** Cualquier otro desenlace deja de ser «un lanzamiento recién guardado». */
    private fun clearLaunchJustStored() {
        if (_state.value.launchJustStored) _state.value = _state.value.copy(launchJustStored = false)
    }

    fun submitLaunch() {
        if (state.value.isSubmitting || state.value.isReadOnly) return
        val items = confirmItems(_state.value.quantities)
        if (items.isEmpty()) return
        val body = items.map { CreateMassasLaunchItem(productCode = it.productCode, boxes = it.boxes) }
        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            try {
            when (val result = repository.createLaunch(state.value.date, body)) {
                is MassasWriteResult.Saved -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        dayView = result.view,
                        quantities = emptyMap(),
                        noticeMessage = UiText.of(R.string.massas_success),
                    )
                    dispatchToErp(result.created, items)
                }
                is MassasWriteResult.Refused -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        errorMessage = refusalMessage(result, R.string.massas_error_create_refused),
                    )
                }
                is MassasWriteResult.Unreachable -> {
                    _state.value = _state.value.copy(
                        isSubmitting = false,
                        errorMessage = UiText.of(R.string.massas_error_offline),
                    )
                }
            }
            } finally {
                _state.value = _state.value.copy(isSubmitting = false)
            }
        }
    }

    /** Los lanzamientos que el ERP ya asentó, tal como los ve la tabla del día. */
    private fun settledLaunchIds(): Set<Int> =
        reconciledLaunchIds(state.value.unifiedRows) + dispatchedLaunchIds

    /**
     * Reads how much work the queue is holding.
     *
     * The queue is the authority and the screen is a copy: counting the items on every write keeps the button
     * from promising zero pending launches while a restart is still owed three.
     */
    private fun refreshQueuedCount() {
        val items = aeroQueueStore.read()?.items.orEmpty()
        val queued = items.size
        val uncertainIds = items.filter { it.uncertain }.flatMap { it.launchIds }.toSet()
        if (queued != state.value.queuedLaunches || uncertainIds != state.value.queueUncertainLaunchIds) {
            _state.value = _state.value.copy(
                queuedLaunches = queued,
                queueUncertainLaunchIds = uncertainIds,
            )
        }
    }

    private fun isAdmin(): Boolean = state.value.currentUser?.role == "Administrador"

    fun canEdit(launch: MassaIndividualLaunch): Boolean {
        if (state.value.isReadOnly) return false
        val user = state.value.currentUser ?: return false
        if (launch.id in state.value.sendingLaunchIds) return false
        if (launch.erpDispatchState != null) return false
        // Nacido de un asiento importado: el asiento ya está en el ERP y el
        // bloqueo es absoluto; ni el camino normal ni el desbloqueo lo tocan.
        if (launch.entLan != null) return false
        // Bloqueado/conciliado no se edita ni se borra por el camino normal, ni siendo
        // Administrador: el override es una acción explícita aparte, con motivo.
        return canEditOrDeleteLaunch(
            launchUserId = launch.userId,
            currentUserId = user.id,
            isToday = !state.value.isReadOnly,
            isReconciled = launch.id in settledLaunchIds(),
        )
    }

    fun startEdit(launch: MassaIndividualLaunch) {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        if (!canEdit(launch)) return
        _state.value = _state.value.copy(
            editingLaunchId = launch.id,
            editingBoxes = launch.boxes.toString(),
            noticeMessage = null,
        )
    }

    fun cancelEdit() {
        _state.value = _state.value.copy(
            editingLaunchId = null,
            editingBoxes = "",
        )
    }

    fun onEditingBoxesChange(value: String) {
        val filtered = value.filter { it in '0'..'9' }
        _state.value = _state.value.copy(editingBoxes = filtered)
    }

    fun saveEdit() {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        val launchId = _state.value.editingLaunchId ?: return
        val boxes = _state.value.editingBoxes.toIntOrNull() ?: return
        if (boxes <= 0) return
        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            try {
                applyEditResult(launchId, boxes, repository.updateLaunch(launchId, boxes, state.value.date))
            } finally {
                _state.value = _state.value.copy(isSubmitting = false)
            }
        }
    }

    private fun applyEditResult(launchId: Int, boxes: Int, result: MassasWriteResult) {
        when (result) {
            is MassasWriteResult.Saved -> {
                _state.value = _state.value.copy(
                    dayView = result.view,
                    editingLaunchId = null,
                    editingBoxes = "",
                    lockedOverrideLaunchId = null,
                    lockedOverrideBoxes = null,
                    noticeMessage = UiText.of(R.string.massas_notice_updated),
                )
            }
            is MassasWriteResult.Refused -> {
                if (isErpLocked(result.statusCode, result.errorCode) && isAdmin() && !isSettledInErp(launchId)) {
                    _state.value = _state.value.copy(
                        editingLaunchId = null,
                        lockedOverrideLaunchId = launchId,
                        lockedOverrideBoxes = boxes,
                    )
                } else {
                    _state.value = _state.value.copy(
                        errorMessage = refusalMessage(result, R.string.massas_error_update),
                    )
                }
            }
            is MassasWriteResult.Unreachable -> {
                _state.value = _state.value.copy(
                    errorMessage = UiText.of(R.string.massas_error_offline),
                )
            }
        }
    }

    fun promptDelete(launchId: Int) {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        val launch = state.value.dayView?.launches?.firstOrNull { it.id == launchId }
        if (launch != null && !canEdit(launch)) return
        if (launch == null && launchId in settledLaunchIds()) return
        _state.value = _state.value.copy(deleteConfirmLaunchId = launchId)
    }

    fun dismissDelete() {
        _state.value = _state.value.copy(deleteConfirmLaunchId = null)
    }

    fun deleteLaunch() {
        if (state.value.isReadOnly || state.value.isSubmitting) return
        val launchId = _state.value.deleteConfirmLaunchId ?: return
        _state.value = _state.value.copy(
            isSubmitting = true,
            deleteConfirmLaunchId = null,
            errorMessage = null,
            noticeMessage = null,
        )
        viewModelScope.launch {
            try {
                applyDeleteResult(launchId, repository.deleteLaunch(launchId, state.value.date))
            } finally {
                _state.value = _state.value.copy(isSubmitting = false)
            }
        }
    }

    private fun applyDeleteResult(launchId: Int, result: MassasWriteResult) {
        when (result) {
            is MassasWriteResult.Saved -> {
                _state.value = _state.value.copy(
                    dayView = result.view,
                    lockedOverrideLaunchId = null,
                    lockedOverrideBoxes = null,
                    resultDialogMessage = UiText.of(R.string.massas_notice_deleted),
                    resultDialogIsSuccess = true,
                )
            }
            is MassasWriteResult.Refused -> {
                if (isErpLocked(result.statusCode, result.errorCode) && isAdmin() && !isSettledInErp(launchId)) {
                    _state.value = _state.value.copy(
                        lockedOverrideLaunchId = launchId,
                        lockedOverrideBoxes = null,
                    )
                } else {
                    _state.value = _state.value.copy(
                        resultDialogMessage = refusalMessage(result, R.string.massas_error_delete),
                        resultDialogIsSuccess = false,
                    )
                }
            }
            is MassasWriteResult.Unreachable -> {
                _state.value = _state.value.copy(
                    resultDialogMessage = UiText.of(R.string.massas_error_offline),
                    resultDialogIsSuccess = false,
                )
            }
        }
    }

    /**
     * ¿El lanzamiento ya tiene asiento en el ERP? Conciliado en la tabla del
     * día, con unidad de despacho confirmada/conciliada, o nacido de un
     * asiento importado (`entLan`: el asiento es el propio lanzamiento,
     * ampliación de Wilkin del 21/12/2026). Con asiento, el bloqueo es
     * absoluto: ningún camino de esta pantalla abre el desbloqueo, y el
     * servidor lo rechaza igual.
     */
    private fun isSettledInErp(launch: MassaIndividualLaunch): Boolean =
        launch.entLan != null ||
            launch.erpDispatchState == "confirmed" ||
            launch.erpDispatchState == "reconciled" ||
            launch.id in reconciledLaunchIds(state.value.unifiedRows)

    private fun isSettledInErp(launchId: Int): Boolean {
        val launch = state.value.dayView?.launches?.firstOrNull { it.id == launchId }
        return (launch != null && isSettledInErp(launch)) ||
            launchId in reconciledLaunchIds(state.value.unifiedRows)
    }

    /** Entrada explícita al override de un lanzamiento bloqueado: solo Administrador. */
    fun requestLockedOverride(launch: MassaIndividualLaunch) {
        if (!isAdmin() || state.value.isSubmitting) return
        if (isSettledInErp(launch)) return
        _state.value = _state.value.copy(
            lockedOverrideLaunchId = launch.id,
            lockedOverrideBoxes = launch.boxes,
        )
    }

    fun isCurrentUserAdmin(): Boolean = isAdmin()

    /** Override admin con motivo: reintenta la edición (boxes != null) o el borrado bloqueado. */
    fun confirmLockedOverride(reason: String, boxesOverride: Int? = null, delete: Boolean = false) {
        val launchId = _state.value.lockedOverrideLaunchId ?: return
        val boxes = if (delete) null else (boxesOverride ?: _state.value.lockedOverrideBoxes)
        val override = ErpLockOverride.of(reason) ?: return
        if (!isAdmin() || state.value.isSubmitting) return
        _state.value = _state.value.copy(isSubmitting = true, errorMessage = null, noticeMessage = null)
        viewModelScope.launch {
            try {
                if (boxes != null) {
                    applyEditResult(launchId, boxes, repository.updateLaunch(launchId, boxes, state.value.date, override))
                } else {
                    applyDeleteResult(launchId, repository.deleteLaunch(launchId, state.value.date, override))
                }
            } finally {
                _state.value = _state.value.copy(isSubmitting = false)
            }
        }
    }

    fun dismissLockedOverride() {
        _state.value = _state.value.copy(lockedOverrideLaunchId = null, lockedOverrideBoxes = null)
    }

    fun onPhoneChange(phone: String) {
        _state.value = _state.value.copy(phone = filterPhoneDigits(phone))
    }

    fun getWhatsAppLink(): String? {
        val view = _state.value.dayView ?: return null
        val message = formatMassasWhatsAppMessage(view, _state.value.unifiedRows, abbreviations())
        // Con datos, la acción está disponible aunque todavía no se haya escrito un teléfono: WhatsApp deja
        // elegir el chat. Sin datos no hay nada que mandar, y ahí sí no hay acción.
        return waMeLink(_state.value.phone, message) ?: whatsAppShareLink(message)
    }

    fun getShareText(): String {
        val view = _state.value.dayView ?: return ""
        // The whole day, not only what this phone launched: an ERP-only worker and his massas travel too.
        return formatMassasWhatsAppMessage(view, _state.value.unifiedRows, abbreviations())
    }

    private fun abbreviations(): WhatsappAbbreviations =
        abbreviationsSource?.table ?: WhatsappAbbreviations.EMPTY

    fun toggleHelpDialog(show: Boolean) {
        _state.value = _state.value.copy(showHelpDialog = show)
    }

    fun clearNotice() {
        _state.value = _state.value.copy(noticeMessage = null)
    }

    fun clearError() {
        _state.value = _state.value.copy(errorMessage = null)
    }

    override fun onCleared() {
        super.onCleared()
        pollingJob?.cancel()
    }
}
