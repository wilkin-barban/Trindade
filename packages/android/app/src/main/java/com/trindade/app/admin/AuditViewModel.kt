package com.trindade.app.admin

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.auth.AuthRepository
import com.trindade.app.contract.models.AuditResponseLogsInner
import com.trindade.app.ui.UiText
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@HiltViewModel
class AuditViewModel @Inject constructor(
    private val repository: AuditRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val loading: Boolean = false,
        val logs: List<AuditResponseLogsInner> = emptyList(),
        val page: Int = 1,
        val totalPages: Int = 1,
        val total: Int = 0,
        val role: String? = null,
        val error: UiText? = null,
        val actionInput: String = "",
        val entityTypeInput: String = "",
        val userIdInput: String = "",
        val appliedAction: String? = null,
        val appliedEntityType: String? = null,
        val appliedUserId: Int? = null,
        val actionOptions: List<String> = emptyList(),
        val entityTypeOptions: List<String> = emptyList(),
        val fromInput: String = "",
        val toInput: String = "",
        val appliedFrom: String? = null,
        val appliedTo: String? = null,
    ) {
        val isAdmin: Boolean get() = !loading && role == ADMIN
        val canGoPrevious: Boolean get() = !loading && isAdmin && page > 1
        val canGoNext: Boolean get() = !loading && isAdmin && page < totalPages
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var loadJob: Job? = null
    private var loadGeneration = 0L
    private var lastRequestedPage = 1
    private var optionsRequested = false

    fun load(page: Int = 1) {
        loadJob?.cancel()
        val generation = ++loadGeneration

        if (page < 1) {
            _state.update {
                it.copy(
                    loading = false,
                    role = null,
                    logs = emptyList(),
                    page = 1,
                    totalPages = 1,
                    total = 0,
                    error = null,
                )
            }
            return
        }

        lastRequestedPage = page

        _state.update {
            it.copy(
                loading = true,
                role = null,
                logs = emptyList(),
                page = 1,
                totalPages = 1,
                total = 0,
                error = null,
            )
        }

        loadJob = viewModelScope.launch {
            val profile = authRepository.profile()
            if (generation != loadGeneration) return@launch

            if (profile == null) {
                _state.update { current ->
                    current.copy(
                        loading = false,
                        role = null,
                        logs = emptyList(),
                        page = 1,
                        totalPages = 1,
                        total = 0,
                        error = UNREACHABLE,
                    )
                }
                return@launch
            }

            val role = profile.role
            if (role != ADMIN) {
                _state.update { current ->
                    current.copy(
                        loading = false,
                        role = null,
                        logs = emptyList(),
                        page = 1,
                        totalPages = 1,
                        total = 0,
                        error = null,
                    )
                }
                return@launch
            }

            if (!optionsRequested) {
                optionsRequested = true
                viewModelScope.launch {
                    val options = repository.options()
                    if (options != null) {
                        _state.update { current ->
                            current.copy(
                                actionOptions = options.actions,
                                entityTypeOptions = options.entityTypes,
                            )
                        }
                    }
                }
            }

            val currentFilters = _state.value
            val response = repository.audit(
                page = page,
                action = currentFilters.appliedAction,
                entityType = currentFilters.appliedEntityType,
                userId = currentFilters.appliedUserId,
                from = currentFilters.appliedFrom,
                to = currentFilters.appliedTo,
            )
            if (generation != loadGeneration) return@launch

            if (response != null) {
                _state.update { current ->
                    current.copy(
                        loading = false,
                        role = ADMIN,
                        logs = response.logs,
                        page = response.page,
                        totalPages = maxOf(1, response.totalPages),
                        total = response.total,
                        error = null,
                    )
                }
            } else {
                _state.update { current ->
                    current.copy(
                        loading = false,
                        role = ADMIN,
                        logs = emptyList(),
                        page = 1,
                        totalPages = 1,
                        total = 0,
                        error = UNREACHABLE,
                    )
                }
            }
        }
    }

    fun onActionChange(value: String) {
        _state.update { it.copy(actionInput = value) }
    }

    fun onEntityTypeChange(value: String) {
        _state.update { it.copy(entityTypeInput = value) }
    }

    fun onUserIdChange(value: String) {
        _state.update { it.copy(userIdInput = value) }
    }

    fun onFromChange(value: String) {
        _state.update { it.copy(fromInput = value) }
    }

    fun onToChange(value: String) {
        _state.update { it.copy(toInput = value) }
    }

    fun applyFilters() {
        val current = _state.value
        val trimmedUserId = current.userIdInput.trim()
        val parsedUserId: Int?
        if (trimmedUserId.isNotEmpty()) {
            val parsed = trimmedUserId.toIntOrNull()
            if (parsed == null || parsed <= 0) {
                _state.update { it.copy(error = INVALID_USER_ID) }
                return
            }
            parsedUserId = parsed
        } else {
            parsedUserId = null
        }

        val fromRaw = current.fromInput.trim()
        val toRaw = current.toInput.trim()
        if (fromRaw.isNotEmpty() && !isValidAuditDate(fromRaw)) {
            _state.update { it.copy(error = INVALID_DATE) }
            return
        }
        if (toRaw.isNotEmpty() && !isValidAuditDate(toRaw)) {
            _state.update { it.copy(error = INVALID_DATE) }
            return
        }
        if (fromRaw.isNotEmpty() && toRaw.isNotEmpty() && fromRaw > toRaw) {
            _state.update { it.copy(error = INVALID_DATE_RANGE) }
            return
        }

        val action = current.actionInput.trim().ifEmpty { null }
        val entityType = current.entityTypeInput.trim().ifEmpty { null }
        val from = fromRaw.ifEmpty { null }
        val to = toRaw.ifEmpty { null }

        _state.update {
            it.copy(
                appliedAction = action,
                appliedEntityType = entityType,
                appliedUserId = parsedUserId,
                appliedFrom = from,
                appliedTo = to,
                error = null,
            )
        }
        load(page = 1)
    }

    fun clearFilters() {
        _state.update {
            it.copy(
                actionInput = "",
                entityTypeInput = "",
                userIdInput = "",
                fromInput = "",
                toInput = "",
                appliedAction = null,
                appliedEntityType = null,
                appliedUserId = null,
                appliedFrom = null,
                appliedTo = null,
                error = null,
            )
        }
        load(page = 1)
    }

    fun retry() {
        if (_state.value.loading) return
        load(page = lastRequestedPage)
    }

    fun previousPage() {
        val current = _state.value
        if (current.canGoPrevious) {
            load(page = current.page - 1)
        }
    }

    fun nextPage() {
        val current = _state.value
        if (current.canGoNext) {
            load(page = current.page + 1)
        }
    }

    companion object {
        const val ADMIN = "Administrador"
        val UNREACHABLE = UiText.of(R.string.admin_error_unreachable)
        val INVALID_USER_ID = UiText.of(R.string.audit_error_invalid_user_id)
        val INVALID_DATE = UiText.of(R.string.admin_audit_error_invalid_date)
        val INVALID_DATE_RANGE = UiText.of(R.string.admin_audit_error_invalid_date_range)
    }
}
