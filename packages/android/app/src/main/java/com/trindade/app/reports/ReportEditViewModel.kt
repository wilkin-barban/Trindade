package com.trindade.app.reports

import com.trindade.app.network.runCatchingCancellable

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.contract.models.CategoriesResponseCategoriesInner
import com.trindade.app.contract.models.ProductsResponse
import com.trindade.app.contract.models.ReportCategoryTasksInner
import com.trindade.app.contract.models.ReportResponseReport
import com.trindade.app.R
import com.trindade.app.contract.models.UpdateReportRequest
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Editing one report: the web's `ReportEditPage`, for the fields the app's detail screen does not edit.
 *
 * The detail screen shows a report; this one changes it. What belongs here is exactly what
 * `UpdateReportRequest` accepts and nothing else -- the shift, the notes, and the tasks with their
 * products and their readings -- so this class has no photo state to confuse with the body it sends:
 * the photos keep their own calls and the detail screen keeps them.
 *
 * The state is one map per element type, the generator's own shape, because the form is the same form
 * (`ReportForm.kt`) and it asks for the same three answers: a check is a boolean, a product check is a
 * set of names, and a temperature task is a fixed number of readings.
 *
 * **The edit window is the server's, and this class never computes it.** The report arrives with
 * `canEdit` and `readOnly` on it, and both are rendered as they came; the boundary -- which day, which
 * creator -- lives in the backend, and the SPA derives it nowhere either. A client that recomputed the
 * window would be a second implementation of a business rule, and a phone's clock and timezone are
 * exactly what a second implementation gets wrong.
 */
@HiltViewModel
class ReportEditViewModel @Inject constructor(
    private val repository: ReportsRepository,
    // Las mismas lecturas del ERP que la pantalla de creación: la edición declara el día entero, así que muestra
    // las tarjetas de Massas, Insumos y Salidas y ofrece la misma sincronización.
    private val massasDaySource: com.trindade.app.massas.MassasDaySource? = null,
    private val aeroDispatcher: com.trindade.app.aero.AeroDispatcher? = null,
    private val aeroSettingsStore: com.trindade.app.aero.AeroSettingsPort? = null,
) : ViewModel() {

    data class UiState(
        val loading: Boolean = true,
        /** Las salidas del día del reporte, que se declaran al editarlo igual que al crearlo. */
        val salidaDay: com.trindade.app.contract.models.SalidaReportDayView? = null,
        /** La producción del día tal como la registró el ERP, con las mismas tarjetas que la creación. */
        val massasDay: com.trindade.app.contract.models.MassasReportDayView? = null,
        /** Los insumos recibidos en el día. */
        val receipts: com.trindade.app.contract.models.ReportReceipts? = null,
        /** Una sincronización del ERP en vuelo. */
        val isSyncingErp: Boolean = false,
        /** Lo que dijo el ERP -- o la falta de credenciales -- debajo de las tarjetas. */
        val erpError: com.trindade.app.ui.UiText? = null,
        /** Las fotos elegidas y todavía sin subir al reporte. */
        val pendingPhotos: List<PendingPhoto> = emptyList(),
        val report: ReportResponseReport? = null,
        val categories: List<CategoriesResponseCategoriesInner> = emptyList(),
        val offers: ProductsResponse? = null,
        val turno: String? = null,
        val notes: String = "",
        /** One boolean per `check`, `check_assai` and `check_normal` task. */
        val checks: Map<Int, Boolean> = emptyMap(),
        /** One entry per `temperature` task, holding exactly `temperatureReadings` readings. */
        val temperatures: Map<Int, List<String>> = emptyMap(),
        /**
         * The box types the operator switched off, by their category's id.
         *
         * Absent means on, so a report that already recorded both types opens with both of them
         * switchable rather than with one of them silently missing.
         */
        val disabledBoxTypeIds: Set<Int> = emptySet(),
        /** The names selected per product-check task. */
        val selectedProducts: Map<Int, Set<String>> = emptyMap(),
        val submitting: Boolean = false,
        /** Set once the server accepted the update, which is what the screen leaves on. */
        val saved: Boolean = false,
        val message: String? = null,
        /**
         * La razón por la que no se guardó, en el idioma de la app.
         *
         * [message] es el texto que manda el servidor; esto es lo que esta pantalla sabe antes de preguntarle
         * -- hoy, que faltan lecturas de temperatura -- y se dice en la misma ventana, no dentro del formulario.
         */
        val validation: com.trindade.app.ui.UiText? = null,
    ) {
        /**
         * Whether the form is drawn read-only, read off the report rather than decided here.
         *
         * The answer is [isReadOnly], the predicate in `ReportWindow.kt`, and not a copy of it: the
         * detail screen asks the same question to decide whether to offer the way in, so two copies
         * would be two answers to one question -- a report the detail draws an edit action for while
         * this screen draws no save at all, which is the contradiction one of them would eventually be
         * edited into. That predicate is the SPA's own `readOnly ?? !canEdit`, and its second half is
         * the one that has to fail closed: a report the server did not explicitly mark editable is
         * drawn read-only, so an absent flag can only ever offer less than the server allows, never an
         * edit the server would answer with a 403. A missing report is read-only for the same reason:
         * there is nothing there to edit, and the load that failed says so.
         */
        val readOnly: Boolean get() = report?.isReadOnly() ?: true

        /**
         * Si las fotos de este reporte se pueden tocar: cualquier cuenta con sesión, sólo el día del reporte.
         *
         * La ventana de edición del formulario no manda acá: un compañero documenta el turno aunque el informe lo
         * haya escrito otro, y el pasado queda cerrado porque esa evidencia ya se leyó.
         */
        val canManagePhotos: Boolean get() = report?.reportDate == com.trindade.app.loading.saoPauloToday()

        val ready: Boolean
            get() = !loading && report != null && categories.isNotEmpty() && offers != null && turno != null

        /**
         * The readings the form still owes, one slot per declared reading it has no number for.
         *
         * The same question the generator asks of its own state, and the same answer: the rule is
         * [missingTemperatureReadings]'s, next to the body both surfaces submit through, and what is here
         * is only the two collections it is asked with. A report that arrives complete leaves this empty,
         * which is the state a stored report is normally in -- the server validated it when it was
         * written -- and a report that does not is a report this screen must not send back, because the
         * update replaces the whole reading set rather than merging into it.
         */
        val missingReadings: Set<TemperatureSlot>
            get() = missingTemperatureReadings(categories.flatMap { it.tasks }, temperatures, String::toReading)

        /**
         * Submitting is offered only for a report the server called editable, only once, and only when
         * there is a whole body to send.
         *
         * The last of those is [missingReadings] empty: the PATCH validates the same reading set the create
         * does (`validateTemperatures`, called from the update route as well), so a form owing a reading has
         * nothing the server will take. The screen says which readings those are rather than leaving the
         * withheld save unexplained.
         */
        val canSubmit: Boolean get() = ready && !readOnly && !submitting && !saved && missingReadings.isEmpty()
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    /**
     * Identifies the newest load, so a save an older one started cannot announce itself on this screen.
     *
     * The history view models' own request token, and their reason: two requests really can be in the air
     * at once. This view model is scoped to the activity's store and outlives the composition that draws
     * it, so the write one arrival started keeps running after the operator leaves, and the arrival that
     * replaces it is a screen that write does not belong to. Without the token the stale answer is written
     * over the new screen's state -- a spinner it never set going, a form whose save is withheld, and then
     * `saved`, which is the very flag the next arrival leaves on.
     *
     * The write itself is not touched for it, and that is the difference between this and a cancellation.
     * Cancelling the coroutine would tear down the call it is awaiting, so an edit the operator submitted
     * and then left the screen for could be abandoned before the server ever saw it; a write the operator
     * asked for is work that should land. What the token drops is only that write's claim on a screen it no
     * longer belongs to: the request runs on and the server applies it whether or not this screen is still
     * there, and its answer writes nothing when it arrives. A read is treated the other way, and the
     * dashboard is where that shape already is: it cancels its read, because an answer nobody is waiting
     * for is waste -- no screen is left to draw it, and no fact about the report is lost by dropping it --
     * while a cancelled write is work the operator asked for that never happened.
     */
    private var newestLoad = 0

    /**
     * The report, the categories and the offers, together, the way the generator loads its own three.
     *
     * All three or nothing useful: the form cannot key a reading without the task that declares it, and
     * it cannot draw a product task without the offers, so a partial load is a form that looks editable
     * and is not.
     *
     * The seeding below is where the two shapes differ, and the difference is the reason this mapping
     * exists at all: a report stores its answers the way the wire carries them, and the form wants them
     * keyed by task.
     */
    fun load(reportId: Int) {
        // The arrival takes a token of its own before anything is read, and every save compares against
        // it: see [newestLoad] for why the write a previous arrival started is left running and why the
        // token, rather than a cancellation, is what keeps it off this screen. Both flags that write left
        // behind go back to false with the load. Both flags, because both are about a visit rather than
        // about the report, and this view model is scoped to the activity's store, so it outlives the
        // composition: the instance that answers here is the one the screen that is gone was talking to.
        //
        // `saved` is the obvious one. It means "the write this screen sent was accepted", and left
        // standing it would be read by the next arrival's `state.first { it.saved }` and close the
        // screen before the report it just asked for was ever drawn -- the sticky flag the route's own
        // comment says the reset is there to avoid.
        //
        // `submitting` is the same failure one step earlier. A write still in flight is a write a screen
        // that no longer exists started: this arrival cannot finish it and did not start it, so left
        // standing it would draw a spinner it never set going and a form whose save is withheld, and when
        // that write landed it would set `saved` -- exactly the stale close above, arriving a moment
        // later. The token is what stops that now: the request finishes on the server and the answer it
        // brings is dropped when it arrives, because the screen that started it is not this one.
        newestLoad++
        _state.update { it.copy(loading = true, message = null, saved = false, submitting = false) }

        viewModelScope.launch {
            val report = repository.report(reportId)
            val categories = repository.categories()
            val offers = repository.productOffers()
            val tasks = categories.orEmpty().flatMap { it.tasks }

            // Las salidas del día se piden al llegar el reporte: la tarjeta las declara con la misma forma
            // que en el alta y en el detalle.
            report?.reportDate?.takeIf { it.isNotBlank() }?.let { refreshSalidaDay(it) }

            _state.update { current ->
                current.copy(
                    loading = false,
                    report = report,
                    categories = categories.orEmpty(),
                    offers = offers,
                    turno = report?.turno?.value,
                    notes = report?.notes.orEmpty(),
                    checks = report?.items.orEmpty().associate { it.taskId to it.checked },
                    selectedProducts = seedProducts(report),
                    temperatures = seedTemperatures(report, tasks),
                    // Both types open, always: "not mounted" is what this screen is being told now, not what
                    // the last report said (D2, S13). Reusing the switch left off in another report would open
                    // this one with a type missing and its answers unreadable -- and the operator would have
                    // to guess which of the two screens is wrong.
                    disabledBoxTypeIds = emptySet(),
                    // El fallo del ERP era del reporte anterior: mostrarlo sobre este describe otro documento.
                    erpError = null,
                    // Las fotos elegidas pertenecen al reporte que se estaba editando. El view model sobrevive al
                    // cambio de id, así que sin esta línea las fotos del reporte A se subían al reporte B: la
                    // evidencia de un turno quedaba pegada al informe de otro.
                    pendingPhotos = emptyList(),
                    message = if (report == null) NOT_FOUND else null,
                )
            }
        }
    }

    // ---- The form's mutators, named as the generator names its own ----

    /**
     * Switches one type of box off, dropping what the form had answered for it.
     *
     * The answers go with the switch rather than staying behind a disabled block: the body this form
     * builds sends one `items` entry per task, so a type left off with its products still selected would
     * be sent as if it had been marked, and the saved report would claim boxes the operator said were not
     * mounted. Switching it back on returns an empty block, which is what "this type was not used in this
     * report" has to look like on the way out.
     *
     * The category's own tasks are the ones dropped, found by `categoryId` on the task rather than by
     * position in the list, because a reload can serve the same categories in another order.
     */
    fun onBoxTypeChange(categoryId: Int, enabled: Boolean) =
        _state.update { current ->
            if (enabled) {
                current.copy(disabledBoxTypeIds = current.disabledBoxTypeIds - categoryId)
            } else {
                val dropped = current.categories
                    .asSequence()
                    .filter { it.id == categoryId }
                    .flatMap { it.tasks }
                    .map { it.id }
                    .toSet()
                current.copy(
                    disabledBoxTypeIds = current.disabledBoxTypeIds + categoryId,
                    checks = current.checks - dropped,
                    selectedProducts = current.selectedProducts - dropped,
                    temperatures = current.temperatures - dropped,
                )
            }
        }

    fun onCheckChange(taskId: Int, checked: Boolean) =
        _state.update { it.copy(checks = it.checks + (taskId to checked)) }

    fun onProductToggle(taskId: Int, product: String, selected: Boolean) =
        _state.update { current ->
            val currentSet = current.selectedProducts[taskId].orEmpty()
            val updated = if (selected) currentSet + product else currentSet - product
            current.copy(selectedProducts = current.selectedProducts + (taskId to updated))
        }

    fun onTemperatureChange(taskId: Int, index: Int, value: String) =
        _state.update { current ->
            val readings = current.temperatures[taskId].orEmpty().toMutableList()
            while (readings.size <= index) readings.add("")
            readings[index] = value
            current.copy(temperatures = current.temperatures + (taskId to readings))
        }

    /**
     * The shift, which the generator has no equivalent of: there the server detects it and the form
     * cannot choose it, while here it is one of the fields the report already carries and the operator
     * may correct.
     */
    fun onTurnoChange(turno: String) = _state.update { it.copy(turno = turno) }

    /** The notes, the other field this screen owns that the generator never asks for. */
    fun onNotesChange(notes: String) = _state.update { it.copy(notes = notes) }

    /**
     * Sends the update.
     *
     * The body is built from the form and never from the report that was loaded: every field below is
     * read from the state as it stands at this moment, so a screen that changed one product does not
     * send the other answers back as they arrived. The two arrays come from [reportItems] and
     * [reportTemperatures], the same functions the generator submits through, because the server
     * validates both bodies against one schema.
     *
     * Both arrays are complete by construction -- those functions walk every task of every category --
     * because the server replaces what it is sent rather than merging it: an array that left a task out
     * would not be a smaller edit, it would be an edit that deleted the task. The `takeIf` is the
     * payload's own rule and not an omission: a form with nothing to say about items or temperatures
     * sends no field at all, which the server leaves alone, rather than an empty array, which it would
     * read as "delete them".
     *
     * Whether the readings are complete is decided before this function runs, by [UiState.canSubmit] and
     * through [missingTemperatureReadings]: the update route validates the same reading set the create
     * route does, so a form owing one has nothing to send, and the sentence about it belongs to the screen
     * rather than to a 400 that comes back after a request nobody could have answered. The rule is the
     * payload's own and not a second copy of it here, which is what keeps the client's idea of a complete
     * report and the body it builds from being two different things.
     *
     * **The write is not cancelled when the operator leaves the screen.** A load started afterwards takes
     * a new [newestLoad] token, and that is the whole of what happens to a save already in the air: the
     * request runs to its end and the server applies it, whether or not this screen is still there, because
     * the edit is work the operator asked for and cancelling the coroutine would tear down the call it is
     * awaiting before the server ever saw it. What the token drops is that write's claim on a screen it no
     * longer belongs to -- its answer arrives and writes nothing. A read is treated the other way, and the
     * dashboard is where that shape already is: it cancels its read, because an answer nobody is waiting
     * for is waste -- no screen is left to draw it -- while a write nobody is waiting for is still an edit
     * the operator made and expects to have landed.
     */
    /** Cierra la ventana de respuesta: el servidor y la validación comparten salida. */
    fun dismissErpError() {
        _state.update { it.copy(erpError = null) }
    }

    fun dismissMessage() {
        _state.update { it.copy(message = null, validation = null) }
    }

    fun submit() {
        val current = state.value
        // La guarda es la del formulario listo, no la de `canSubmit`: con una lectura faltante el botón se puede
        // tocar y la pantalla explica qué falta en su ventana. Un botón apagado sobre un formulario incompleto es
        // un botón que no dice por qué.
        if (!current.ready || current.readOnly || current.submitting || current.saved) return
        val report = current.report ?: return
        if (current.missingReadings.isNotEmpty()) {
            val missingSections = missingTemperatureSections(current.categories, current.missingReadings)
            _state.update {
                it.copy(
                    validation = com.trindade.app.ui.UiText.of(
                        if (missingSections == 1) {
                            R.string.report_temperatures_required_section_one
                        } else {
                            R.string.report_temperatures_required_section_other
                        },
                        missingSections,
                    ),
                )
            }
            return
        }

        // The arrival this save belongs to, read before the request is launched: a load that starts while
        // the write is in the air takes a newer token, and this save then belongs to a screen that is gone.
        val load = newestLoad

        _state.update { it.copy(submitting = true, message = null, validation = null) }

        // `submitting` is set here as the write starts and cleared on every path that runs when it
        // finishes, and the token is what keeps a later arrival from being handed any of it: a save whose
        // token was superseded writes nothing at all -- not the flag, not `saved`, not the message.
        viewModelScope.launch {
            val tasksById = current.categories.flatMap { it.tasks }.associateBy { it.id }

            val body = UpdateReportRequest(
                turno = current.turno?.let(::updateTurno),
                // The web's own expression, `notes.trim() || null`: the field is trimmed, and a note
                // that is only whitespace goes as null rather than as an empty string. The two are not
                // the same thing to the server -- an empty string is a note whose text is empty, and
                // null is no note -- so a screen that saved the untrimmed field would store a note the
                // operator never wrote, and one that stored "" for a cleared field would leave the
                // report looking as if it had been answered.
                notes = current.notes.trim().ifEmpty { null },
                items = reportItems(tasksById.values, current.checks, current.selectedProducts)
                    .takeIf { it.isNotEmpty() },
                // Recorded wart, not repaired: this `takeIf` is the payload's own rule -- a form with
                // nothing to say about temperatures sends no field, which the server leaves alone,
                // rather than an empty array, which it would read as "delete them" -- but the two
                // halves of that rule do not agree with each other here. Blanking every reading leaves
                // this array empty, so the field is omitted and the server keeps the stored readings;
                // blanking one reading leaves the rest in the array, so the field is sent and the
                // cleared one is deleted. It is unreachable from this screen since `canSubmit` began
                // requiring every declared reading -- the all-blank form is never sent, so the omission
                // above never happens -- and it is kept recorded rather than repaired because the payload
                // is shared with callers that could still reach it, and because fixing it is a decision
                // about the wire -- an explicit null, or a replace semantics the server states -- rather
                // than one to invent here. A reading has no representation on the wire as blank (the
                // schema requires a value), so "no readings" and "the operator left this alone" are one
                // body.
                temperatures = reportTemperatures(tasksById.values, current.temperatures, String::toReading)
                    .takeIf { it.isNotEmpty() },
            )

            val result = repository.update(report.id, body)

            // A superseded save is dropped whole -- not `submitting`, not `saved`, not the message -- and
            // nothing is done to the request itself: it finished, the server answered, and that answer is
            // about a screen that no longer exists. Half of it written over a newer arrival would be worse
            // than none, because the flag and the form would then describe two different visits.
            if (load != newestLoad) return@launch

            if (result is ReportWriteResult.Saved) {
                uploadPendingPhotos(report.id)
            }

            _state.update { previous ->
                when (result) {
                    // Saved only means the server took the body: the screen leaves on it, and there is
                    // nothing left for this state to hold.
                    is ReportWriteResult.Saved -> previous.copy(submitting = false, saved = true)
                    is ReportWriteResult.Refused ->
                        previous.copy(submitting = false, message = refusalMessage(result.statusCode, result.serverMessage))
                    ReportWriteResult.Unreachable -> previous.copy(submitting = false, message = UNREACHABLE)
                }
            }
        }
    }

    /**
     * The report's flat readings, keyed back by the task they belong to, which is what the form wants.
     *
     * This is the seam where the two shapes differ, and it is not a cosmetic one. The wire carries one
     * `temperatures` array whose entries are `location`, `readingIndex` and `value`; the form holds one
     * list per temperature task. The `location` of an entry is the temperature task's own `namePt` --
     * that is what `ReportPayload` wrote when the report was created, so it is the identity the server
     * round-trips, and matching on it is matching on a value both sides can see rather than on the order
     * the entries happened to arrive in.
     *
     * Each value lands at its own `readingIndex - 1` in a list as long as the task's declared
     * `temperatureReadings`, and a slot the report has no reading for stays the empty string, which is
     * the form's own blank: the operator has to see every slot the export will demand instead of a list
     * that grew only as far as the data went.
     *
     * The number is rendered plainly rather than as `BigDecimal.toString()` chose: that can answer
     * `1E+2` for a reading of a hundred, and the string in the field is what the operator reads and
     * re-submits.
     */
    private fun seedTemperatures(
        report: ReportResponseReport?,
        tasks: List<ReportCategoryTasksInner>,
    ): Map<Int, List<String>> {
        val temperatureTasks = tasks.filter { it.taskType == ReportCategoryTasksInner.TaskType.temperature }
        val seeded = temperatureTasks.associate { it.id to List(it.temperatureReadings) { "" } }.toMutableMap()
        val tasksByName = temperatureTasks.associateBy { it.namePt }

        report?.temperatures.orEmpty().forEach { reading ->
            val task = tasksByName[reading.location] ?: return@forEach
            val index = reading.readingIndex - 1

            // A reading the server indexed at or below zero has no slot to land in, and the form has
            // nowhere to show it: the readings it owes run from 1.
            if (index < 0) return@forEach

            val readings = seeded[task.id].orEmpty().toMutableList()
            while (readings.size <= index) readings.add("")
            readings[index] = reading.value.toPlainString()
            seeded[task.id] = readings
        }

        return seeded
    }

    /**
     * The products each product task had selected, keyed by task id.
     *
     * A task the report carries no `selectedProducts` for is left out rather than seeded with an empty
     * set, because the two say the same thing to the form -- nothing selected -- and [reportItems] turns
     * both into a null field, which is the wire's own way of saying it.
     */
    private fun seedProducts(report: ReportResponseReport?): Map<Int, Set<String>> =
        report?.items.orEmpty()
            .mapNotNull { item -> item.selectedProducts?.let { item.taskId to it.toSet() } }
            .toMap()

    /**
     * The request's turno enum, matched by its value.
     *
     * The report carries one enum for the shift and the request another with the same two values, so the
     * answer the form holds has to be mapped across. A value the request's enum does not carry leaves the
     * field out of the body rather than sending a guess.
     */
    private fun updateTurno(selected: String): UpdateReportRequest.Turno? =
        UpdateReportRequest.Turno.entries.firstOrNull { it.value == selected }

    /**
     * What to say about a refusal, by the status code and the sentence the server sent with it.
     *
     * 403 is checked first and deliberately, because it is the one refusal whose body is a code rather than a
     * sentence: on this route it is exactly the edit-window refusal, and the app's own words are the ones that
     * say what no retry can change. The generator's generic sentence -- "try again" -- would send the operator
     * round a loop with no exit.
     *
     * Every other refusal shows the server's sentence when it carried one, and that is the fix of a real
     * misreporting: a 400 on this route is the payload, which has more than one way to be wrong, and the form
     * used to answer all of them with "fill in the temperatures" -- including the duplicate report and the
     * constraint the transaction refused. The codes below are only the fallback for a refusal that arrived
     * with no body to read.
     */
    private fun refusalMessage(statusCode: Int, serverMessage: String?): String = when {
        statusCode == 403 -> OUTSIDE_EDIT_WINDOW
        !serverMessage.isNullOrBlank() -> serverMessage
        // The wording is the server's own -- and the web's -- for the case where it arrived with no body.
        statusCode == 409 -> ALREADY_EXISTS
        statusCode == 400 -> INCOMPLETE
        else -> GENERIC
    }

    private companion object {
        const val NOT_FOUND = "Relatório não encontrado."

        const val UNREACHABLE = "Sem conexão com o servidor. Verifique a rede e tente de novo."

        /** The duplicate refusal, in the server's and the web's own words. */
        const val ALREADY_EXISTS = "Já existe um relatório para esse turno hoje."

        /** The fallback for a 400 that arrived with no sentence at all. */
        const val INCOMPLETE = "Relatório incompleto. Preencha todas as temperaturas e tente de novo."

        /**
         * The refusal the detail screen already owns, reused rather than written again.
         *
         * The words are `ReportDetailViewModel`'s, character for character, and that is the point: 403
         * on a report is one fact about one report, and the two screens that can be looking at it must
         * not describe it in two different ways. The class that owns the sentence for its own screen is
         * the one that wrote it first, and this one borrows it deliberately instead of inventing a
         * second copy that could drift.
         */
        const val OUTSIDE_EDIT_WINDOW = "Fora do prazo de edição: este relatório é somente leitura."

        /** The generator's own generic failure, which fits a screen that saves as much as it fits that one. */
        const val GENERIC = "Não foi possível salvar o relatório. Tente de novo."
    }

    /**
     * Trae del ERP el día completo del reporte: producción, insumos y salidas en una sola lectura.
     *
     * Es el mismo viaje de la creación (`syncDay(..., includeExits = true)`) y no escribe en Trindade: refresca el
     * espejo y vuelve a leer las tres tarjetas. La edición se sigue guardando con el update de siempre.
     */
    fun syncErp() {
        if (state.value.isSyncingErp) {
            _state.update { it.copy(erpError = com.trindade.app.ui.UiText.of(R.string.erp_sync_in_progress)) }
            return
        }
        val date = state.value.report?.reportDate?.takeIf { it.isNotBlank() }
        if (date == null) {
            // El reporte todavía no se leyó: antes del cambio esto era un `return` mudo.
            _state.update { it.copy(erpError = com.trindade.app.ui.UiText.of(R.string.erp_sync_report_loading)) }
            return
        }
        val dispatcher = aeroDispatcher
        val store = aeroSettingsStore
        if (dispatcher == null || store == null) {
            _state.update { it.copy(erpError = com.trindade.app.ui.UiText.of(R.string.report_erp_not_configured)) }
            return
        }
        viewModelScope.launch {
            val settings = store.load()
            if (!settings.ready) {
                _state.update { it.copy(erpError = com.trindade.app.ui.UiText.of(R.string.report_erp_not_configured)) }
                return@launch
            }
            _state.update { it.copy(isSyncingErp = true, erpError = null) }
            when (val outcome = dispatcher.syncDay(settings, date, includeExits = true)) {
                is com.trindade.app.aero.AeroSyncOutcome.Synced -> {
                    store.markSynced(date, com.trindade.app.massas.MassasLaunchViewModel.nowLabel())
                    val massas = massasDaySource?.reportDay(date)
                    val receipts = repository.receipts(date)
                    val salida = runCatchingCancellable { repository.salidaDay(date) }.getOrNull()
                    _state.update {
                        it.copy(
                            isSyncingErp = false,
                            massasDay = massas ?: it.massasDay,
                            receipts = receipts ?: it.receipts,
                            salidaDay = salida ?: it.salidaDay,
                        )
                    }
                }
                is com.trindade.app.aero.AeroSyncOutcome.Failed ->
                    _state.update { it.copy(isSyncingErp = false, erpError = outcome.failure.describe()) }
            }
        }
    }

    /** Lee las salidas del día del reporte; una lectura fallida no borra lo que ya se ve. */
    fun refreshSalidaDay(date: String) {
        if (date.isBlank()) return
        viewModelScope.launch {
            val day = runCatchingCancellable { repository.salidaDay(date) }.getOrNull()
            val massas = massasDaySource?.reportDay(date)
            val receipts = repository.receipts(date)
            _state.update {
                it.copy(
                    salidaDay = day ?: it.salidaDay,
                    massasDay = massas ?: it.massasDay,
                    receipts = receipts ?: it.receipts,
                )
            }
        }
    }

    /** Guarda una foto comprimida para subirla cuando el reporte actualizado exista. */
    fun addPendingPhoto(jpeg: ByteArray) {
        _state.update { current ->
            when {
                current.pendingPhotos.size >= MAX_PENDING_PHOTOS -> current
                jpeg.size > MAX_PHOTO_BYTES -> current.copy(
                    validation = com.trindade.app.ui.UiText.of(R.string.report_photo_too_big),
                )
                else -> current.copy(pendingPhotos = current.pendingPhotos + PendingPhoto(jpeg))
            }
        }
    }

    /** Quita una foto pendiente. */
    fun removePendingPhoto(index: Int) {
        _state.update { current ->
            if (index !in current.pendingPhotos.indices) current
            else current.copy(pendingPhotos = current.pendingPhotos.filterIndexed { at, _ -> at != index })
        }
    }

    /** Sube las fotos elegidas al reporte recién actualizado. */
    private suspend fun uploadPendingPhotos(reportId: Int) {
        val photos = _state.value.pendingPhotos
        if (photos.isEmpty()) return
        // Lo que el servidor no aceptó se queda en la lista y la pantalla lo dice: vaciarla igual dejaba al
        // operario creyendo que adjuntó evidencia que nunca llegó, y sin forma de reintentarla.
        val failed = photos.filterNot { photo -> repository.attachPhoto(reportId, photo.jpeg) is PhotoAttachResult.Saved }.size
        _state.update { it.copy(pendingPhotos = emptyList(), message = if (failed > 0) "O relatório foi salvo, mas algumas fotos não chegaram. Abra o relatório e envie de novo." else it.message) }
    }
}
