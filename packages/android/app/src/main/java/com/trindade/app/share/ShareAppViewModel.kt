package com.trindade.app.share

import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import com.trindade.app.admin.UsersRepository
import com.trindade.app.auth.AuthRepository
import com.trindade.app.auth.RolePolicy
import com.trindade.app.admin.UserWriteResult
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.CreateAdminUserRequest
import com.trindade.app.contract.models.PreparedRelease
import com.trindade.app.network.SystemApi
import com.trindade.app.network.runCatchingCancellable
import com.trindade.app.ui.UiText
import com.trindade.app.ui.filterPhoneDigits
import com.trindade.app.ui.toWhatsAppNumber
import com.trindade.app.ui.waMeLink
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import retrofit2.Response
import java.util.Locale
import javax.inject.Inject

data class ShareFeedback(
    val message: UiText,
    val isSuccess: Boolean,
)

/**
 * Compartir el acceso sin inventar credenciales.
 *
 * La temporal la genera el servidor al crear la cuenta o al restablecer la de una existente, y
 * vuelve una sola vez: acá se guarda ligada a ese usuario -- id y login -- y cualquier cambio de
 * nombre, modo, usuario o del interruptor de credenciales la invalida, porque una temporal pegada
 * a otra persona es la contraseña de otro en el mensaje de este. Antes de crear o restablecer no
 * hay contraseña que prometer: la vista previa no lleva ninguna y copiar/enviar con credenciales
 * queda bloqueado hasta que el servidor entregue una.
 */
@HiltViewModel
class ShareAppViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val usersRepository: UsersRepository,
    /** Wired by Hilt in the app and left inert by default, so a screen drawn without a backend says so. */
    private val prepareApkApi: PrepareApkApi? = null,
    private val systemApi: SystemApi? = null,
) : ViewModel() {

    data class UiState(
        val platform: SharePlatform = SharePlatform.ANDROID,
        val release: ShareReleaseInfo = ShareReleaseInfo(),
        val users: List<AdminUserResponseUser> = emptyList(),
        val selectedUserId: Int? = null,
        val displayName: String = "",
        val username: String = "",
        val includeCredentials: Boolean = true,
        /** Creation is the default: the admin already knows the person's name, and leaving to the admin panel is
         * where the sharing stops happening. */
        val credentialMode: ShareCredentialMode = ShareCredentialMode.CREATE,
        val quickName: String = "",
        val quickUsername: String = "",
        /** The login is derived from the name until the admin types over it, and never after. */
        val usernameEdited: Boolean = false,
        /** The login whose account was already created in this visit, so sharing twice does not create twice. */
        val createdUsername: String? = null,
        /**
         * La temporal que el servidor entregó, y de quién es. Sin dueño no se comparte: los dos
         * campos de dueño son lo que ata la contraseña a la persona del mensaje.
         */
        val temporaryPassword: String? = null,
        val temporaryForUserId: Int? = null,
        val temporaryForUsername: String? = null,
        val resettingPassword: Boolean = false,
        val creating: Boolean = false,
        val createSuccess: Boolean = false,
        val createError: ShareCreateError? = null,
        val phone: String = "",
        val isAdmin: Boolean = false,
        val note: String = "",
        val actionFeedback: ShareFeedback? = null,
        /** The server is preparing the APK: the button says so instead of accepting a second tap. */
        val preparingApk: Boolean = false,
        /** The release the server prepared, with the four facts the dialog shows. */
        val preparedApk: PreparedApk? = null,
        /** Why the preparation was refused, as the sentence this app draws for that code. */
        val apkPrepareError: ShareApkPrepareError? = null,
    )

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()
    private var knownUsernames: Set<String> = emptySet()

    init {
        val userRole = authRepository.sessionRole()
        val admin = userRole == RolePolicy.ADMIN
        _state.update { it.copy(isAdmin = admin) }
        if (admin) {
            loadUsers()
        }
        if (systemApi != null) {
            loadLatestRelease(systemApi)
        }
    }

    private fun loadLatestRelease(api: SystemApi) {
        viewModelScope.launch {
            val body = runCatchingCancellable { api.latestRelease() }.getOrNull()
                ?.takeIf { it.isSuccessful }?.body() ?: return@launch
            val normalizedVersion = body.version.trim().takeIf { it.isNotEmpty() }
                ?.let { if (it.startsWith("v", ignoreCase = true)) it else "v$it" }
            _state.update { s ->
                s.copy(
                    release = s.release.copy(
                        version = normalizedVersion ?: s.release.version,
                        apkUrl = body.apkUrl.ifBlank { s.release.apkUrl },
                        webUrl = body.webUrl.ifBlank { s.release.webUrl },
                    ),
                )
            }
        }
    }

    fun loadUsers() {
        viewModelScope.launch {
            val list = usersRepository.users()
            if (list != null) {
                knownUsernames = list.map { it.username }.toSet()
                val activeWorkers = list.filter { user ->
                    user.isActive == 1 &&
                        user.roleId != 1 &&
                        !user.roleName.equals(RolePolicy.ADMIN, ignoreCase = true)
                }
                _state.update { it.copy(users = activeWorkers) }
            }
        }
    }

    fun onPlatformSelect(platform: SharePlatform) {
        _state.update { it.copy(platform = platform) }
    }

    fun onUserSelect(userId: Int?) {
        if (userId == null) {
            _state.update {
                it.copy(selectedUserId = null, displayName = "", username = "").withoutTemporary()
            }
            return
        }
        val found = _state.value.users.find { it.id == userId }
        if (found != null) {
            _state.update {
                it.copy(
                    selectedUserId = userId,
                    displayName = found.displayName,
                    username = found.username,
                    actionFeedback = null,
                ).withoutTemporary()
            }
        }
    }

    fun onIncludeCredentialsToggle(enabled: Boolean) {
        _state.update { it.copy(includeCredentials = enabled).withoutTemporary() }
    }

    fun onCredentialModeSelect(mode: ShareCredentialMode) {
        _state.update {
            it.copy(credentialMode = mode, createError = null, createSuccess = false)
                .withoutTemporary()
        }
    }

    fun onQuickNameChange(value: String) {
        _state.update { state ->
            state.copy(
                quickName = value,
                createError = null,
                createSuccess = false,
                createdUsername = null,
                quickUsername = if (state.usernameEdited) state.quickUsername else deriveUsername(value),
            ).withoutTemporary()
        }
    }

    /** The admin's own login wins over the derivation from here on, even if the name changes again. */
    fun onQuickUsernameChange(value: String) {
        _state.update {
            it.copy(
                quickUsername = deriveUsername(value),
                usernameEdited = true,
                createError = null,
                createSuccess = false,
                createdUsername = null,
            ).withoutTemporary()
        }
    }

    /** The login the message and the account use: what the admin typed, or what the name suggests. */
    fun quickLogin(): String = _state.value.quickUsername.ifBlank { deriveUsername(_state.value.quickName) }

    /** La temporal vigente para la persona que el mensaje nombra ahora, o null si no hay una suya. */
    fun currentTemporaryPassword(): String? {
        val s = _state.value
        val temporary = s.temporaryPassword?.takeIf { it.isNotBlank() } ?: return null
        return when (s.credentialMode) {
            ShareCredentialMode.CREATE ->
                temporary.takeIf {
                    s.temporaryForUsername.equals(quickLogin().trim(), ignoreCase = true)
                }
            ShareCredentialMode.EXISTING ->
                temporary.takeIf {
                    s.selectedUserId != null &&
                        s.temporaryForUserId == s.selectedUserId &&
                        s.temporaryForUsername.equals(s.username.trim(), ignoreCase = true)
                }
        }
    }

    /**
     * Si copiar o enviar puede llevar credenciales ahora. Sin temporal del servidor no puede: el
     * mensaje saldría prometiendo un acceso que nadie creó, o con la contraseña de otra persona.
     */
    fun canShareCredentials(): Boolean {
        val s = _state.value
        if (!s.isAdmin || !s.includeCredentials) return true
        return currentTemporaryPassword() != null
    }

    /**
     * Creates the worker explicitly when the admin taps [ + Cadastrar Operário ].
     *
     * Sin contraseña en el pedido: la genera el servidor y vuelve como `temporary_password`, que
     * queda guardada ligada a este login para el mensaje. Un login que ya existe no se «crea» de
     * nuevo ni se comparte con una contraseña supuesta: para esa persona está el modo existente y
     * su restablecimiento.
     */
    fun createWorker() {
        val s = _state.value
        val displayName = s.quickName.trim()
        val username = quickLogin().trim().lowercase()
        if (displayName.isEmpty()) {
            _state.update { it.copy(createError = ShareCreateError.NAME_REQUIRED, createSuccess = false) }
            return
        }
        if (username.isEmpty()) {
            _state.update { it.copy(createError = ShareCreateError.USERNAME_REQUIRED, createSuccess = false) }
            return
        }
        if (s.createdUsername == username && currentTemporaryPassword() != null) {
            _state.update { it.copy(createSuccess = true, createError = null) }
            return
        }
        if (existingWorker(s, username)) {
            _state.update {
                it.copy(createSuccess = false, createError = ShareCreateError.ALREADY_EXISTS)
            }
            return
        }

        viewModelScope.launch {
            _state.update { it.copy(creating = true, createError = null, createSuccess = false) }
            val result = usersRepository.create(
                CreateAdminUserRequest(
                    username = username,
                    displayName = displayName,
                    roleId = CreateAdminUserRequest.RoleId._2,
                ),
            )
            when (result) {
                is UserWriteResult.Saved -> {
                    val temporary = result.temporaryPassword?.takeIf { it.isNotBlank() }
                    if (temporary == null) {
                        // La cuenta existe pero el servidor no entregó temporal: no hay credencial
                        // que compartir y decir «listo» sería prometer un acceso sin contraseña.
                        _state.update {
                            it.copy(
                                creating = false,
                                createdUsername = username,
                                createSuccess = false,
                                createError = ShareCreateError.REFUSED,
                            ).withoutTemporary()
                        }
                    } else {
                        _state.update {
                            it.copy(
                                creating = false,
                                createdUsername = username,
                                createSuccess = true,
                                createError = null,
                                temporaryPassword = temporary,
                                temporaryForUserId = result.user?.id,
                                temporaryForUsername = result.user?.username ?: username,
                            )
                        }
                    }
                    loadUsers()
                }
                is UserWriteResult.Refused -> {
                    _state.update {
                        it.copy(
                            creating = false,
                            createSuccess = false,
                            createError = if (result.status == 409) ShareCreateError.DUPLICATED else ShareCreateError.REFUSED,
                        )
                    }
                }
                UserWriteResult.Unreachable -> {
                    _state.update { it.copy(creating = false, createSuccess = false, createError = ShareCreateError.UNREACHABLE) }
                }
            }
        }
    }

    /**
     * Restablece la contraseña del usuario existente elegido, solo cuando el administrador lo pide.
     *
     * Nada de PATCH silencioso ni contraseña precargada: el botón es el acto, el servidor genera la
     * temporal y la actual deja de valer. La temporal queda ligada a ese usuario para el mensaje.
     */
    fun resetExistingPassword() {
        val s = _state.value
        if (s.resettingPassword) return
        val userId = s.selectedUserId
        val selected = userId?.let { id -> s.users.find { it.id == id } }
        if (userId == null ||
            selected == null ||
            selected.isActive != 1 ||
            selected.roleId == 1 ||
            selected.roleName.equals(RolePolicy.ADMIN, ignoreCase = true)
        ) {
            showFeedback(R.string.share_select_user_required, isSuccess = false)
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(resettingPassword = true, actionFeedback = null) }
            when (val result = usersRepository.resetUserPassword(userId)) {
                is UserWriteResult.Saved -> {
                    val temporary = result.temporaryPassword?.takeIf { it.isNotBlank() }
                    if (temporary == null) {
                        _state.update {
                            it.copy(resettingPassword = false).withoutTemporary()
                        }
                        showFeedback(R.string.share_reset_refused, isSuccess = false)
                    } else {
                        _state.update {
                            it.copy(
                                resettingPassword = false,
                                temporaryPassword = temporary,
                                temporaryForUserId = userId,
                                temporaryForUsername = result.user?.username ?: selected.username,
                            )
                        }
                        showFeedback(R.string.share_reset_success, isSuccess = true)
                    }
                    loadUsers()
                }
                is UserWriteResult.Refused -> {
                    _state.update { it.copy(resettingPassword = false) }
                    showFeedback(R.string.share_reset_refused, isSuccess = false)
                }
                UserWriteResult.Unreachable -> {
                    _state.update { it.copy(resettingPassword = false) }
                    showFeedback(R.string.admin_error_unreachable, isSuccess = false)
                }
            }
        }
    }

    private fun existingWorker(state: UiState, username: String): Boolean =
        knownUsernames.any { it.equals(username, ignoreCase = true) } ||
            state.users.any { it.username.equals(username, ignoreCase = true) }

    /**
     * La puerta de copiar/enviar: con credenciales incluidas, solo se sale con la temporal que el
     * servidor entregó para esta persona. No crea ni restablece nada por detrás.
     */
    suspend fun ensureWorkerCreated(): Boolean {
        val s = _state.value
        if (!s.isAdmin || !s.includeCredentials) return true
        if (canShareCredentials()) return true
        if (s.credentialMode == ShareCredentialMode.CREATE) {
            _state.update { it.copy(createError = ShareCreateError.CREATION_REQUIRED) }
        } else if (s.selectedUserId == null) {
            showFeedback(R.string.share_select_user_required, isSuccess = false)
        } else {
            showFeedback(R.string.share_reset_required, isSuccess = false)
        }
        return false
    }

    fun onPhoneChange(raw: String) {
        _state.update { it.copy(phone = filterPhoneDigits(raw)) }
    }

    fun onNote(text: String) {
        _state.update { it.copy(note = text) }
    }

    fun showFeedback(@StringRes resId: Int, isSuccess: Boolean) {
        _state.update {
            it.copy(actionFeedback = ShareFeedback(message = UiText.of(resId), isSuccess = isSuccess))
        }
    }

    fun dismissFeedback() {
        _state.update {
            it.copy(
                createSuccess = false,
                createError = null,
                preparedApk = null,
                apkPrepareError = null,
                note = "",
                actionFeedback = null,
            )
        }
    }

    fun message(): String {
        val s = _state.value
        val temporary = currentTemporaryPassword()
        val creds = when {
            !s.isAdmin || !s.includeCredentials -> null
            s.credentialMode == ShareCredentialMode.CREATE -> {
                val login = quickLogin()
                if (temporary == null || login.isBlank()) {
                    // Antes de crear, la vista previa saluda y muestra los enlaces, pero no promete
                    // usuario ni contraseña de una cuenta que todavía no existe.
                    ShareCredentials(enabled = false, displayName = s.quickName.ifBlank { null })
                } else {
                    ShareCredentials(
                        enabled = true,
                        displayName = s.quickName.ifBlank { null },
                        username = login,
                        password = temporary,
                    )
                }
            }
            temporary == null || s.username.isBlank() ->
                ShareCredentials(enabled = false, displayName = s.displayName.ifBlank { null })
            else -> ShareCredentials(
                enabled = true,
                displayName = s.displayName.ifBlank { null },
                username = s.username,
                password = temporary,
            )
        }
        return buildShareMessage(
            ShareMessageParams(
                platform = s.platform,
                release = s.release,
                credentials = creds,
                locale = Locale.getDefault().language,
            ),
        )
    }

    /** La temporal deja de ser de esta pantalla en cuanto cambia a quién va dirigido el mensaje. */
    private fun UiState.withoutTemporary(): UiState = copy(
        temporaryPassword = null,
        temporaryForUserId = null,
        temporaryForUsername = null,
    )

    /**
     * Asks the server to prepare this deployment's APK: it downloads the latest release, verifies it, and
     * only then serves it. Nothing is shared and nothing is downloaded here -- the phone learns which build
     * is now served, and the file itself travels by WhatsApp afterwards.
     *
     * It touches no account: creating the worker and resetting a password are their own explicit buttons.
     * A button that says "prepare" and resets a real worker's password behind it is a silent effect on a
     * person's data.
     */
    fun prepareApk() {
        if (_state.value.preparingApk) return
        viewModelScope.launch {
            // The answer belongs to the action that opened it: a refusal left by an earlier one would be
            // drawn first and would hide the release this attempt prepared.
            _state.update {
                it.copy(
                    preparingApk = true,
                    preparedApk = null,
                    apkPrepareError = null,
                    createError = null,
                    createSuccess = false,
                )
            }
            val api = prepareApkApi
            // No API is the same fact as no answer: a screen drawn without a backend must say so instead of
            // claiming it prepared something.
            val answer = if (api == null) null else runCatchingCancellable { api.prepareApk() }
            _state.update { state ->
                if (answer == null || answer.isFailure) {
                    state.copy(preparingApk = false, apkPrepareError = ShareApkPrepareError.UNREACHABLE)
                } else {
                    answer.getOrThrow().asPreparedState(state)
                }
            }
        }
    }

    /**
     * What the server answered, as the state this screen reads.
     *
     * A successful `200` is the release it now serves. A refusal is the code in its envelope and never the
     * `message` beside it: that sentence is English, written for whoever reads the API log.
     */
    private fun Response<PreparedRelease>.asPreparedState(state: UiState): UiState {
        val release = body()
        if (isSuccessful && release != null) {
            return state.copy(
                preparingApk = false,
                preparedApk = PreparedApk(
                    version = release.version,
                    buildNumber = release.buildNumber,
                    size = release.propertySize,
                    sha256 = release.sha256,
                ),
            )
        }
        if (isSuccessful) {
            // A 200 with no body names no release, so there is nothing to show and nothing to celebrate.
            return state.copy(preparingApk = false, apkPrepareError = ShareApkPrepareError.REFUSED)
        }
        val errorBody = runCatching { errorBody()?.string() }.getOrNull()
        return state.copy(
            preparingApk = false,
            apkPrepareError = ShareApkPrepareError.of(code = refusalCode(errorBody), status = code()),
        )
    }

    fun whatsappLink(): String? {
        val number = toWhatsAppNumber(_state.value.phone)
        if (number.isEmpty()) return null
        return waMeLink(number, message())
    }
}
