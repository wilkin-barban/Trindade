package com.trindade.app.admin

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.auth.AuthRepository
import com.trindade.app.contract.models.AdminDriverResponseDriver
import com.trindade.app.contract.models.CreateAdminDriverRequest
import com.trindade.app.contract.models.UpdateAdminDriverRequest
import com.trindade.app.ui.components.AdminOutcome
import com.trindade.app.ui.UiText
import com.trindade.app.ui.cleanPhone
import com.trindade.app.ui.filterPhoneInput
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@HiltViewModel
class DriversViewModel @Inject constructor(
    private val repository: DriversRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {
    data class UiState(
        val loading: Boolean = true,
        val saving: Boolean = false,
        val drivers: List<AdminDriverResponseDriver> = emptyList(),
        val role: String? = null,
        val currentUserId: Int? = null,
        val editingId: Int? = null,
        val name: String = "",
        val phone: String = "",
        val driverType: String = "fletero",
        val error: UiText? = null,
        val refusedStatus: Int? = null,
        val outcome: AdminOutcome? = null,
    ) {
        val phoneEnabled: Boolean get() = !saving && driverType != CASA
        val displayedPhone: String get() = if (driverType == CASA) "" else phone
        val isAdmin: Boolean get() = role == ADMIN

        /** Solo lectura real para el trabajador en el Panel Admin (D1): ver [TasksViewModel.UiState.canCreate]. */
        val canCreate: Boolean get() = isAdmin
        fun canEdit(driver: AdminDriverResponseDriver): Boolean = isAdmin
        fun canToggle(driver: AdminDriverResponseDriver): Boolean = isAdmin

        /**
         * La regla de Wilkin (30/12/2026), reflejada del servidor: un fletero lo excluye
         * cualquier rol que opera el panel; uno de la casa, solo el administrador. Con historia
         * (cronogramas) no lo excluye nadie: el botón queda deshabilitado con el motivo.
         */
        fun canDelete(driver: AdminDriverResponseDriver): Boolean =
            !driver.hasHistory && (isAdmin || driver.driverType == AdminDriverResponseDriver.DriverType.fletero)
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()
    private var reading: Job? = null

    /** Refresh on entry/write; an older request must not replace the latest driver list. */
    fun load() {
        reading?.cancel()
        _state.update { it.copy(loading = true, error = null, refusedStatus = null) }
        reading = viewModelScope.launch {
            val profile = authRepository.profile()
            val drivers = repository.drivers()
            if (profile == null || drivers == null) {
                _state.update { it.copy(loading = false, drivers = emptyList(), role = null, currentUserId = null, error = UNREACHABLE) }
                return@launch
            }
            _state.update { it.copy(loading = false, drivers = drivers, role = profile.role,
                currentUserId = profile.id, error = null) }
        }
    }

    fun onNameChange(value: String) = changeForm { copy(name = value) }

    /**
     * The field keeps only what can belong to a number while the operator types; the tidying happens
     * once, on the save, so the spacing they are writing is not eaten keystroke by keystroke.
     */
    fun onPhoneChange(value: String) = changeForm { copy(phone = filterPhoneInput(value)) }
    fun onDriverTypeChange(value: String) = changeForm {
        copy(driverType = if (isAdmin) value else FLETERO)
    }

    fun edit(driver: AdminDriverResponseDriver) {
        val current = _state.value
        if (current.loading || !current.canEdit(driver) || current.saving) return
        _state.update { it.copy(editingId = driver.id, name = driver.name,
            phone = driver.phone.orEmpty(), driverType = driver.driverType.value, error = null) }
    }

    fun cancelEdit() = _state.update {
        it.copy(editingId = null, name = "", phone = "", driverType = FLETERO,
            error = null, refusedStatus = null)
    }

    fun dismissOutcome() {
        _state.update { it.copy(outcome = null) }
    }

    fun save() {
        val current = _state.value
        if (current.loading || current.saving || !current.canCreate) return
        val name = current.name.trim().takeIf(String::isNotEmpty) ?: return validation(NAME)
        val type = if (current.isAdmin) current.driverType else FLETERO
        if (type != CASA && type != FLETERO) return validation(DRIVER_TYPE)
        val driverType = when (type) {
            CASA -> CreateAdminDriverRequest.DriverType.casa
            else -> CreateAdminDriverRequest.DriverType.fletero
        }
        // An emptied field on an edit is the operator asking for the number to go, and the repository
        // turns that empty value into the explicit null the endpoint reads as removal. On a create,
        // empty is simply a number nobody has yet, so the key stays out of the body.
        val cleanedPhone = if (type == CASA) "" else cleanPhone(current.phone)
        val phone = if (current.editingId != null) cleanedPhone else cleanedPhone.ifEmpty { null }
        val isCreate = current.editingId == null
        val successMessage = if (isCreate) CREATED else UPDATED

        _state.update { it.copy(saving = true, error = null, refusedStatus = null) }
        viewModelScope.launch {
            val result = current.editingId?.let { id ->
                repository.update(id, UpdateAdminDriverRequest(
                    name = name, phone = phone,
                    driverType = if (current.isAdmin) UpdateAdminDriverRequest.DriverType.valueOf(type) else null,
                ))
            } ?: repository.create(
                CreateAdminDriverRequest(
                    name = name,
                    phone = phone,
                    driverType = driverType,
                ),
            )
            finishWrite(result, successMessage)
        }
    }

    fun toggle(driver: AdminDriverResponseDriver) {
        val current = _state.value
        if (current.loading || !current.canToggle(driver) || current.saving) return
        write(UPDATED) {
            repository.update(driver.id, UpdateAdminDriverRequest(
                isActive = if (driver.isActive == 1) UpdateAdminDriverRequest.IsActive._0 else UpdateAdminDriverRequest.IsActive._1,
            ))
        }
    }

    fun delete(driver: AdminDriverResponseDriver) {
        val current = _state.value
        if (current.loading || !current.canDelete(driver) || current.saving) return
        _state.update { it.copy(saving = true, error = null, refusedStatus = null) }
        viewModelScope.launch {
            when (val result = repository.delete(driver.id)) {
                DriverDeleteResult.Deleted -> {
                    _state.update {
                        it.copy(saving = false, outcome = AdminOutcome(isSuccess = true, message = DELETED))
                    }
                    load()
                }
                // Un rechazo se anuncia UNA sola vez, en la línea de error de la pantalla: el
                // modal de resultado queda para los éxitos, que no tienen otra superficie.
                is DriverDeleteResult.Refused -> _state.update {
                    it.copy(saving = false, error = refusedMessage(result), refusedStatus = result.status, outcome = null)
                }
                DriverDeleteResult.Unreachable -> _state.update {
                    it.copy(saving = false, error = UNREACHABLE, refusedStatus = null, outcome = null)
                }
            }
        }
    }

    /**
     * El rechazo con historia trae su propio mensaje, con el detalle por tipo y la salida
     * (desactivar); el de la casa en manos de un trabajador trae el suyo. Cualquier otro
     * rechazo sigue genérico.
     */
    private fun refusedMessage(result: DriverDeleteResult.Refused): UiText {
        val counts = result.historyCounts
        return when {
            result.code == DriversRepository.DRIVER_HAS_HISTORY_CODE && counts != null ->
                UiText.of(R.string.drivers_error_has_history, counts.loadingSchedules, counts.total)
            result.code == DriversRepository.DRIVER_CASA_ADMIN_ONLY_CODE -> CASA_ADMIN_ONLY
            else -> REFUSED
        }
    }

    private fun write(successMessage: UiText, call: suspend () -> DriverWriteResult) {
        val current = _state.value
        if (current.loading || current.saving) return
        _state.update { it.copy(saving = true, error = null, refusedStatus = null) }
        viewModelScope.launch { finishWrite(call(), successMessage) }
    }

    private suspend fun finishWrite(result: DriverWriteResult, successMessage: UiText) {
        when (result) {
            is DriverWriteResult.Saved -> {
                _state.update {
                    it.copy(
                        saving = false,
                        editingId = null,
                        name = "",
                        phone = "",
                        driverType = FLETERO,
                        outcome = AdminOutcome(isSuccess = true, message = successMessage),
                    )
                }
                load()
            }
            is DriverWriteResult.Refused -> _state.update {
                it.copy(
                    saving = false,
                    error = REFUSED,
                    refusedStatus = result.status,
                    outcome = AdminOutcome(isSuccess = false, message = REFUSED),
                )
            }
            DriverWriteResult.Unreachable -> _state.update {
                it.copy(
                    saving = false,
                    error = UNREACHABLE,
                    outcome = AdminOutcome(isSuccess = false, message = UNREACHABLE),
                )
            }
        }
    }

    private fun changeForm(change: UiState.() -> UiState) = _state.update { it.change().copy(error = null, refusedStatus = null) }
    private fun validation(message: UiText) = _state.update { it.copy(error = message, refusedStatus = null) }

    companion object {
        const val ADMIN = "Administrador"
        const val WORKER = "Trabalhador"
        const val CASA = "casa"
        const val FLETERO = "fletero"
        val CREATED = UiText.of(R.string.admin_drivers_created)
        val UPDATED = UiText.of(R.string.admin_drivers_updated)
        val DELETED = UiText.of(R.string.admin_drivers_deleted)
        val NAME = UiText.of(R.string.drivers_error_name)
        val DRIVER_TYPE = UiText.of(R.string.drivers_error_type)
        val REFUSED = UiText.of(R.string.drivers_error_refused)
        val CASA_ADMIN_ONLY = UiText.of(R.string.drivers_error_casa_admin_only)
        val UNREACHABLE = UiText.of(R.string.admin_error_unreachable)
    }
}
