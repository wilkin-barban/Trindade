package com.trindade.app.auth

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.R
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Por qué el cambio obligatorio no avanzó; la pantalla convierte cada caso en su frase. */
sealed interface MustChangeMessage {
    data object SameAsCurrent : MustChangeMessage
    data object TooShort : MustChangeMessage
    data object TooManyBytes : MustChangeMessage
    data object Mismatch : MustChangeMessage
    data object Unreachable : MustChangeMessage

    /** La frase del servidor, tal como llegó: es la única que describe su rechazo. */
    data class FromServer(val text: String) : MustChangeMessage
}

/**
 * La puerta del primer acceso: la cuenta entró con la temporal y la app no se abre hasta cambiarla.
 *
 * El servidor ya cerró la otra mitad -- con el flag activo solo responde `me`, `profile`,
 * `change-password` y `logout`, y el resto es 403 `auth.password_change_required` -- así que esta
 * pantalla no es la autorización: es el único camino que queda, dibujado. No hay «volver a la app»
 * porque no hay app detrás: salir es cerrar sesión, y el atrás físico no hace nada.
 *
 * El éxito olvida la sesión local porque el cambio revocó todas las sesiones en el servidor, esta
 * incluida: se vuelve al login y se entra con la nueva, que es también la prueba de que quedó.
 */
@HiltViewModel
class MustChangePasswordViewModel @Inject constructor(
    private val repository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val currentPassword: String = "",
        val newPassword: String = "",
        val confirmPassword: String = "",
        val submitting: Boolean = false,
        val message: MustChangeMessage? = null,
        /** El cambio se hizo y la sesión local ya se olvidó: la ruta vuelve al login con el aviso. */
        val done: Boolean = false,
        /** La persona eligió salir en vez de cambiar: la sesión se cerró y la ruta vuelve al login. */
        val signedOut: Boolean = false,
    ) {
        val canSubmit: Boolean
            get() = !submitting &&
                currentPassword.isNotEmpty() &&
                newPassword.isNotEmpty() &&
                confirmPassword.isNotEmpty()
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    fun onCurrentPasswordChange(value: String) =
        _state.update { it.copy(currentPassword = value, message = null) }

    fun onNewPasswordChange(value: String) =
        _state.update { it.copy(newPassword = value, message = null) }

    fun onConfirmPasswordChange(value: String) =
        _state.update { it.copy(confirmPassword = value, message = null) }

    fun submit() {
        val current = _state.value
        if (!current.canSubmit) return
        // Las tres reglas locales se dicen acá y no se mandan: el servidor también rechaza la nueva
        // igual a la actual, pero pedirle que lo diga es un viaje para oír lo que ya se sabe.
        val localMessage = when {
            current.newPassword == current.currentPassword -> MustChangeMessage.SameAsCurrent
            PasswordPolicy.violationOf(current.newPassword) ==
                PasswordPolicy.Violation.TOO_FEW_GRAPHEMES -> MustChangeMessage.TooShort
            PasswordPolicy.violationOf(current.newPassword) ==
                PasswordPolicy.Violation.TOO_MANY_BYTES -> MustChangeMessage.TooManyBytes
            current.confirmPassword != current.newPassword -> MustChangeMessage.Mismatch
            else -> null
        }
        if (localMessage != null) {
            _state.update { it.copy(message = localMessage) }
            return
        }

        _state.update { it.copy(submitting = true, message = null) }
        viewModelScope.launch {
            when (val result = repository.changePassword(current.currentPassword, current.newPassword)) {
                PasswordChangeResult.Changed -> {
                    repository.forgetSession()
                    _state.update {
                        it.copy(
                            submitting = false,
                            currentPassword = "",
                            newPassword = "",
                            confirmPassword = "",
                            done = true,
                        )
                    }
                }
                is PasswordChangeResult.Rejected -> _state.update {
                    it.copy(submitting = false, message = MustChangeMessage.FromServer(result.message))
                }
                PasswordChangeResult.Unreachable -> _state.update {
                    it.copy(submitting = false, message = MustChangeMessage.Unreachable)
                }
            }
        }
    }

    /** Salir sin cambiar: la sesión se cierra de verdad, en el servidor y en el aparato. */
    fun logout() {
        if (_state.value.submitting) return
        _state.update { it.copy(submitting = true, message = null) }
        viewModelScope.launch {
            repository.logout()
            _state.update {
                it.copy(
                    submitting = false,
                    currentPassword = "",
                    newPassword = "",
                    confirmPassword = "",
                    signedOut = true,
                )
            }
        }
    }
}

@Composable
fun MustChangePasswordRoute(
    onPasswordChanged: () -> Unit,
    onSignedOut: () -> Unit,
    viewModel: MustChangePasswordViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    // Sin atrás a la app: detrás de esta pantalla no hay nada que la cuenta pueda usar todavía.
    BackHandler(enabled = true) { }
    LaunchedEffect(state.done) {
        if (state.done) onPasswordChanged()
    }
    LaunchedEffect(state.signedOut) {
        if (state.signedOut) onSignedOut()
    }
    MustChangePasswordScreen(
        state = state,
        onCurrentPasswordChange = viewModel::onCurrentPasswordChange,
        onNewPasswordChange = viewModel::onNewPasswordChange,
        onConfirmPasswordChange = viewModel::onConfirmPasswordChange,
        onSubmit = viewModel::submit,
        onLogout = viewModel::logout,
    )
}

@Composable
fun MustChangePasswordScreen(
    state: MustChangePasswordViewModel.UiState,
    onCurrentPasswordChange: (String) -> Unit,
    onNewPasswordChange: (String) -> Unit,
    onConfirmPasswordChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BoxWithConstraints(modifier = modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .heightIn(min = maxHeight)
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = stringResource(R.string.must_change_title),
                style = MaterialTheme.typography.headlineMedium,
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = stringResource(R.string.must_change_intro),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(24.dp))

            PasswordField(
                value = state.currentPassword,
                onValueChange = onCurrentPasswordChange,
                label = stringResource(R.string.must_change_current),
                enabled = !state.submitting,
            )
            Spacer(Modifier.height(12.dp))
            PasswordField(
                value = state.newPassword,
                onValueChange = onNewPasswordChange,
                label = stringResource(R.string.must_change_new),
                enabled = !state.submitting,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = stringResource(R.string.profile_password_rule, PasswordPolicy.MIN_GRAPHEMES),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            PasswordField(
                value = state.confirmPassword,
                onValueChange = onConfirmPasswordChange,
                label = stringResource(R.string.must_change_confirm),
                enabled = !state.submitting,
            )

            state.message?.let { message ->
                Spacer(Modifier.height(12.dp))
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = when (message) {
                            MustChangeMessage.SameAsCurrent ->
                                stringResource(R.string.must_change_same_as_current)
                            MustChangeMessage.TooShort ->
                                stringResource(R.string.users_error_password_too_short)
                            MustChangeMessage.TooManyBytes ->
                                stringResource(R.string.users_error_password_too_many_bytes)
                            MustChangeMessage.Mismatch ->
                                stringResource(R.string.must_change_mismatch)
                            MustChangeMessage.Unreachable ->
                                stringResource(R.string.must_change_unreachable)
                            is MustChangeMessage.FromServer ->
                                AuthRepository.normalizeServerAuthError(message.text) ?: message.text
                        },
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            Spacer(Modifier.height(24.dp))
            Button(
                onClick = onSubmit,
                enabled = state.canSubmit,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                if (state.submitting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.onPrimary,
                    )
                    Spacer(Modifier.width(8.dp))
                }
                Text(
                    text = stringResource(R.string.must_change_submit),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = onLogout,
                enabled = !state.submitting,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.must_change_logout),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
private fun PasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    enabled: Boolean,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        singleLine = true,
        enabled = enabled,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        modifier = Modifier.fillMaxWidth(),
    )
}

/**
 * La sesión guardada no trae el flag (versión anterior) y el servidor todavía no contestó, o no
 * contestó: la app no se muestra a ciegas. Reintentar vuelve a preguntar; salir cierra la sesión.
 */
@Composable
fun SessionCheckScreen(
    checking: Boolean,
    onRetry: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BackHandler(enabled = true) { }
    Column(
        modifier = modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = stringResource(R.string.session_check_title),
            style = MaterialTheme.typography.headlineMedium,
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = stringResource(
                if (checking) R.string.session_check_intro else R.string.session_check_failed,
            ),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(24.dp))
        if (checking) {
            CircularProgressIndicator()
        } else {
            Button(
                onClick = onRetry,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.session_check_retry),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = onLogout,
                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp),
            ) {
                Text(
                    text = stringResource(R.string.must_change_logout),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}
