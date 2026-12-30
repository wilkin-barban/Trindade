package com.trindade.app.admin

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.auth.AuthRepository
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.CreateAdminUserRequest
import com.trindade.app.contract.models.UpdateAdminUserRequest
import com.trindade.app.ui.UiText
import com.trindade.app.ui.components.AdminOutcome
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@HiltViewModel
class UsersViewModel @Inject constructor(
    private val repository: UsersRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {
    data class UiState(
        val loading: Boolean = true,
        val saving: Boolean = false,
        val users: List<AdminUserResponseUser> = emptyList(),
        val role: String? = null,
        val currentUserId: Int? = null,
        val editingId: Int? = null,
        val username: String = "",
        val displayName: String = "",
        val roleId: Int = DEFAULT_ROLE_ID,
        val isActive: Int = 1,
        val deleteTarget: AdminUserResponseUser? = null,
        /** La fila cuya exclusión definitiva espera confirmación: solo inactiva y con historia. */
        val definitiveDeleteTarget: AdminUserResponseUser? = null,
        /** La fila cuyo restablecimiento espera confirmación: la contraseña actual deja de valer. */
        val resetTarget: AdminUserResponseUser? = null,
        /**
         * La temporal que el servidor acaba de generar, para mostrarla una sola vez. Al cerrar el
         * diálogo se borra del estado: no queda copia en la pantalla ni en el ViewModel.
         */
        val temporaryPassword: TemporaryPasswordNotice? = null,
        val error: UiText? = null,
        val refusedStatus: Int? = null,
        val outcome: AdminOutcome? = null,
    ) {
        val isAdmin: Boolean get() = role == ADMIN
        val isEditing: Boolean get() = editingId != null
        val isSelfEditing: Boolean get() = isEditing && editingId == currentUserId
        val isEditingSelf: Boolean get() = isSelfEditing
        val canEditUsername: Boolean get() = !isSelfEditing
        val canChangeUsername: Boolean get() = !isSelfEditing
        val canChangeRole: Boolean get() = !isSelfEditing
        val canChangeStatus: Boolean get() = !isSelfEditing

        fun canEdit(user: AdminUserResponseUser): Boolean = isAdmin
        fun canToggle(user: AdminUserResponseUser): Boolean = isAdmin && user.id != currentUserId
        fun canDelete(user: AdminUserResponseUser): Boolean =
            isAdmin && user.id != currentUserId && !user.hasHistory

        /**
         * La definitiva es solo para la historia que la normal no puede tocar, y solo con la
         * cuenta ya desactivada: activa con historia primero se desactiva (y la pantalla lo
         * dice), e inactiva sin historia va por la exclusión normal.
         */
        fun canDeleteDefinitive(user: AdminUserResponseUser): Boolean =
            isAdmin && user.id != currentUserId && user.isActive == 0 && user.hasHistory

        /** Restablecer es de filas ajenas: la propia contraseña se cambia desde el perfil. */
        fun canResetPassword(user: AdminUserResponseUser): Boolean =
            isAdmin && user.id != currentUserId
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()
    private var reading: Job? = null

    /** Reload on arrival and after writes; cancelling prevents stale responses replacing the newest catalog. */
    fun load() {
        reading?.cancel()
        _state.update { it.copy(loading = true, error = null, refusedStatus = null) }
        reading = viewModelScope.launch {
            val profile = authRepository.profile()
            if (profile == null) {
                _state.update {
                    it.copy(
                        loading = false,
                        role = null,
                        currentUserId = null,
                        error = UNREACHABLE,
                        users = emptyList(),
                    )
                }
                return@launch
            }
            if (profile.role != ADMIN) {
                _state.update {
                    it.copy(
                        loading = false,
                        role = profile.role,
                        currentUserId = profile.id,
                        users = emptyList(),
                        error = null,
                    )
                }
                return@launch
            }
            val users = repository.users()
            if (users == null) {
                _state.update { it.copy(loading = false, error = UNREACHABLE, users = emptyList()) }
                return@launch
            }
            _state.update {
                it.copy(
                    loading = false,
                    users = users,
                    role = profile.role,
                    currentUserId = profile.id,
                    error = null,
                )
            }
        }
    }

    fun onUsernameChange(value: String) {
        if (_state.value.isSelfEditing) return
        changeForm { copy(username = value) }
    }

    fun onDisplayNameChange(value: String) = changeForm { copy(displayName = value) }

    fun onRoleIdChange(value: Int) {
        if (_state.value.isSelfEditing) return
        changeForm { copy(roleId = value) }
    }

    fun onRoleChange(value: Int) = onRoleIdChange(value)

    fun onIsActiveChange(value: Int) {
        if (_state.value.isSelfEditing) return
        changeForm { copy(isActive = value) }
    }

    fun onStatusChange(value: Int) = onIsActiveChange(value)

    fun edit(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canEdit(user)) return
        _state.update {
            it.copy(
                editingId = user.id,
                username = user.username,
                displayName = user.displayName,
                roleId = user.roleId,
                isActive = user.isActive,
                error = null,
                refusedStatus = null,
            )
        }
    }

    fun cancelEdit() {
        _state.update {
            it.copy(
                editingId = null,
                username = "",
                displayName = "",
                roleId = DEFAULT_ROLE_ID,
                isActive = 1,
                error = null,
                refusedStatus = null,
            )
        }
    }

    fun dismissOutcome() {
        _state.update { it.copy(outcome = null) }
    }

    fun requestDelete(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canDelete(user)) return
        _state.update { it.copy(deleteTarget = user, error = null, refusedStatus = null) }
    }

    fun cancelDelete() {
        _state.update { it.copy(deleteTarget = null) }
    }

    fun requestDefinitiveDelete(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canDeleteDefinitive(user)) return
        _state.update { it.copy(definitiveDeleteTarget = user, error = null, refusedStatus = null) }
    }

    fun cancelDefinitiveDelete() {
        _state.update { it.copy(definitiveDeleteTarget = null) }
    }

    fun confirmDefinitiveDelete() {
        val current = _state.value
        if (current.loading || current.saving) return
        val target = current.definitiveDeleteTarget ?: return
        if (!current.canDeleteDefinitive(target)) return
        _state.update { it.copy(definitiveDeleteTarget = null) }
        write(DELETED_DEFINITIVE) { repository.deleteDefinitive(target.id) }
    }

    fun confirmDelete() {
        val current = _state.value
        if (current.loading || current.saving) return
        val target = current.deleteTarget ?: return
        if (!current.canDelete(target)) return
        _state.update { it.copy(deleteTarget = null) }
        delete(target)
    }

    private fun delete(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canDelete(user)) return
        write(DELETED) { repository.delete(user.id) }
    }

    fun toggle(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canToggle(user)) return
        write(UPDATED) {
            repository.update(
                user.id,
                UpdateAdminUserRequest(
                    isActive = if (user.isActive == 1) UpdateAdminUserRequest.IsActive._0 else UpdateAdminUserRequest.IsActive._1,
                ),
            )
        }
    }

    fun requestResetPassword(user: AdminUserResponseUser) {
        val current = _state.value
        if (current.loading || current.saving || !current.canResetPassword(user)) return
        _state.update { it.copy(resetTarget = user, error = null, refusedStatus = null) }
    }

    fun cancelResetPassword() {
        _state.update { it.copy(resetTarget = null) }
    }

    fun confirmResetPassword() {
        val current = _state.value
        if (current.loading || current.saving) return
        val target = current.resetTarget ?: return
        if (!current.canResetPassword(target)) return
        _state.update { it.copy(resetTarget = null) }
        write(PASSWORD_RESET) { repository.resetUserPassword(target.id) }
    }

    /** Cerrar el diálogo de la temporal la borra: era de un solo uso y ya se entregó o se perdió. */
    fun dismissTemporaryPassword() {
        _state.update { it.copy(temporaryPassword = null) }
    }

    fun save() {
        val current = _state.value
        if (current.loading || current.saving || !current.isAdmin) return

        val username = current.username.trim()
        val displayName = current.displayName.trim()

        // Sin campo de contraseña: el alta la genera el servidor y la edición no la toca. Cambiar
        // la de otro es restablecer, con su botón y su confirmación; la propia, desde el perfil.
        if (current.isSelfEditing) {
            if (displayName.isEmpty()) return validation(DISPLAY_NAME)
        } else {
            if (username.isEmpty()) return validation(USERNAME)
            if (displayName.isEmpty()) return validation(DISPLAY_NAME)
        }

        val isCreate = current.editingId == null
        val successMessage = if (isCreate) CREATED else UPDATED
        _state.update { it.copy(saving = true, error = null, refusedStatus = null) }
        viewModelScope.launch {
            val result = current.editingId?.let { id ->
                val request = if (current.isSelfEditing) {
                    UpdateAdminUserRequest(displayName = displayName)
                } else {
                    UpdateAdminUserRequest(
                        username = username,
                        displayName = displayName,
                        roleId = if (current.roleId == 1) UpdateAdminUserRequest.RoleId._1 else UpdateAdminUserRequest.RoleId._2,
                        isActive = if (current.isActive == 1) UpdateAdminUserRequest.IsActive._1 else UpdateAdminUserRequest.IsActive._0,
                    )
                }
                repository.update(id, request)
            } ?: repository.create(
                CreateAdminUserRequest(
                    username = username,
                    displayName = displayName,
                    roleId = if (current.roleId == 1) CreateAdminUserRequest.RoleId._1 else CreateAdminUserRequest.RoleId._2,
                ),
            )
            finishWrite(result, successMessage)
        }
    }

    private fun write(successMessage: UiText, call: suspend () -> UserWriteResult) {
        if (_state.value.loading || _state.value.saving) return
        _state.update { it.copy(saving = true, error = null, refusedStatus = null) }
        viewModelScope.launch { finishWrite(call(), successMessage) }
    }

    private fun finishWrite(result: UserWriteResult, successMessage: UiText) {
        when (result) {
            is UserWriteResult.Saved -> {
                _state.update {
                    it.copy(
                        saving = false,
                        editingId = null,
                        username = "",
                        displayName = "",
                        roleId = DEFAULT_ROLE_ID,
                        isActive = 1,
                        deleteTarget = null,
                        definitiveDeleteTarget = null,
                        resetTarget = null,
                        // La temporal reemplaza al aviso de éxito: es el dato que hay que entregar,
                        // y dos diálogos seguidos es como se cierra el primero sin leer el segundo.
                        temporaryPassword = result.temporaryPassword?.let { temporary ->
                            TemporaryPasswordNotice(
                                username = result.user?.username ?: it.username,
                                password = temporary,
                            )
                        },
                        error = null,
                        refusedStatus = null,
                        outcome = if (result.temporaryPassword == null) {
                            AdminOutcome(isSuccess = true, message = successMessage)
                        } else {
                            null
                        },
                    )
                }
                load()
            }
            // Un rechazo se anuncia UNA sola vez, en la línea de error de la pantalla: antes el
            // mismo genérico salía en línea y en el modal de resultado a la vez. El modal queda
            // para los éxitos, que no tienen otra superficie. Lo mismo para Unreachable, que
            // compartía el defecto.
            is UserWriteResult.Refused -> _state.update {
                it.copy(
                    saving = false,
                    error = refusedMessage(result),
                    refusedStatus = result.status,
                    outcome = null,
                )
            }
            UserWriteResult.Unreachable -> _state.update {
                it.copy(
                    saving = false,
                    error = UNREACHABLE,
                    refusedStatus = null,
                    outcome = null,
                )
            }
        }
    }

    /**
     * El rechazo con historia trae su propio mensaje, con el detalle por tipo y la salida
     * (desactivar): es el único rechazo con código conocido; cualquier otro sigue genérico.
     */
    private fun refusedMessage(result: UserWriteResult.Refused): UiText {
        if (result.code == UsersRepository.USER_MUST_BE_DEACTIVATED_CODE) {
            return UiText.of(R.string.users_error_must_be_deactivated)
        }
        val counts = result.historyCounts
        return if (result.code == UsersRepository.USER_HAS_HISTORY_CODE && counts != null) {
            UiText.of(
                R.string.users_error_has_history,
                counts.reports,
                counts.massaLaunches,
                counts.salidaMovements,
                counts.total,
            )
        } else {
            REFUSED
        }
    }

    private fun changeForm(change: UiState.() -> UiState) = _state.update { it.change().copy(error = null, refusedStatus = null) }
    private fun validation(message: UiText) = _state.update { it.copy(error = message, refusedStatus = null) }

    companion object {
        const val ADMIN = "Administrador"
        const val WORKER = "Trabalhador"
        const val DEFAULT_ROLE_ID = 2
        val CREATED = UiText.of(R.string.admin_users_created)
        val UPDATED = UiText.of(R.string.admin_users_updated)
        val DELETED = UiText.of(R.string.admin_users_deleted)
        val DELETED_DEFINITIVE = UiText.of(R.string.users_definitive_deleted)
        val PASSWORD_RESET = UiText.of(R.string.admin_users_password_reset)
        val USERNAME = UiText.of(R.string.users_error_username)
        val DISPLAY_NAME = UiText.of(R.string.users_error_display_name)
        val REFUSED = UiText.of(R.string.users_error_refused)
        val UNREACHABLE = UiText.of(R.string.admin_error_unreachable)
    }
}

/** La temporal recién generada y de quién es: se muestra una vez y se borra al cerrar. */
data class TemporaryPasswordNotice(
    val username: String,
    val password: String,
)
