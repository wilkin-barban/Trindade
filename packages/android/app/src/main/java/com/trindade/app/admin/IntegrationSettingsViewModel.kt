package com.trindade.app.admin

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.aero.AeroErpClient
import com.trindade.app.aero.AeroMirrorPort
import com.trindade.app.aero.AeroReachability
import com.trindade.app.aero.AeroReachabilityPort
import com.trindade.app.aero.AeroSettings
import com.trindade.app.aero.AeroSettingsPort
import com.trindade.app.aero.AeroSettingsPermissions
import com.trindade.app.aero.AeroTestResult
import com.trindade.app.aero.aeroEndpoint
import com.trindade.app.aero.aeroSettingsEditable
import com.trindade.app.aero.AeroAudit
import com.trindade.app.aero.AeroAuditAttempt
import com.trindade.app.aero.AeroDiagnosis
import com.trindade.app.aero.AeroFailure
import com.trindade.app.aero.AeroFailureCode
import com.trindade.app.aero.auditCode
import com.trindade.app.aero.failure
import com.trindade.app.aero.toFailure
import com.trindade.app.R
import com.trindade.app.ui.UiText
import com.trindade.app.auth.AeroCredentialSyncer
import com.trindade.app.auth.AuthRepository
import com.trindade.app.contract.models.AeroVaultSettingsDeleteRequest
import com.trindade.app.contract.models.AeroVaultSettingsRequest
import com.trindade.app.network.AeroVaultApi
import com.trindade.app.network.runCatchingCancellable
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The integration, as a screen the panel opens.
 *
 * The address is the only field with a rule of its own: it decides where every launch of the shift goes, so it
 * stays with the owner account, while the credentials belong to whoever is holding the phone. That split is
 * decided by [aeroSettingsEditable] and enforced here, not by hiding the field -- the operator sees the address
 * and cannot move it, which is the honest version of "you are not allowed to change this".
 */
@HiltViewModel
class IntegrationSettingsViewModel @Inject constructor(
    private val store: AeroSettingsPort,
    private val client: AeroErpClient,
    private val reachability: AeroReachabilityPort,
    private val authRepository: AuthRepository,
    /**
     * The shared audit log, because a probe is a query to the ERP like a launch is.
     *
     * The same port the dispatcher writes through, so the test of the connection lands in the same file, with the
     * same prefix, as the launch it is testing the way for. A second mechanism would be a second thing to keep
     * true.
     */
    private val audit: AeroMirrorPort,
    private val aeroCredentialSyncer: AeroCredentialSyncer = AeroCredentialSyncer { },
    private val aeroVaultApi: AeroVaultApi? = null,
) : ViewModel() {

    data class UiState(
        val wsUrl: String = "",
        val username: String = "",
        val password: String = "",
        val userCode: String = "",
        val currentUser: String = "",
        val isAdmin: Boolean = false,
        /** Hay credencial guardada; su valor nunca entra al estado ni se muestra. */
        val hasStoredPassword: Boolean = false,
        /** Contraseña de Trindade para reautenticar el cambio; se borra al guardar. */
        val reauthPassword: String = "",
        val isConfigured: Boolean = false,
        val isSaving: Boolean = false,
        /**
         * What the last action answered, as the resource the screen resolves.
         *
         * It travelled as a Portuguese `String` before, which meant a Spanish operator read the panel in
         * Spanish and its answers in Portuguese.
         */
        val message: UiText? = null,
        val messageIsError: Boolean = false,
        /** True while a probe is in flight, so the button can say so. */
        val isTesting: Boolean = false,
    ) {
        /** Listo para guardar/probar: clave nueva escrita o una ya guardada que se conserva. */
        val ready: Boolean
            get() = AeroSettings(wsUrl, username, password.ifBlank { if (hasStoredPassword) "stored" else "" }, userCode).ready

        val permissions: AeroSettingsPermissions get() = aeroSettingsEditable(currentUser)
    }

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    /**
     * Fills the form from the device and from who is holding it.
     *
     * The name comes from the session and not from the APK: the address lock is per operator, so the wrong
     * name here would either hand the address to a worker or hide it from the owner.
     */
    fun load() {
        val stored = store.load()
        _state.value = _state.value.copy(
            wsUrl = stored.wsUrl,
            username = stored.username,
            // La credencial guardada no se revela: el campo arranca vacío y vacío significa conservar.
            password = "",
            hasStoredPassword = stored.password.isNotEmpty(),
            reauthPassword = "",
            isAdmin = authRepository.sessionRole() == com.trindade.app.auth.RolePolicy.ADMIN,
            userCode = stored.userCode,
            isConfigured = store.isConfigured(),
        )
        viewModelScope.launch {
            // Sync: si el admin colocó/cambió/borró la credencial, el teléfono la toma.
            runCatchingCancellable { aeroCredentialSyncer.sync() }
            val synced = store.load()
            _state.update {
                it.copy(
                    wsUrl = synced.wsUrl,
                    username = synced.username,
                    password = "",
                    hasStoredPassword = synced.password.isNotEmpty(),
                    userCode = synced.userCode,
                    isConfigured = store.isConfigured() && synced.password.isNotEmpty(),
                )
            }
            val profile = authRepository.profile()
            val name = profile?.username.orEmpty()
            _state.update {
                it.copy(
                    currentUser = name,
                    isAdmin = profile?.role == com.trindade.app.auth.RolePolicy.ADMIN || it.isAdmin,
                    // The operator's own ERP login is pre-filled with their name once and only while the
                    // field is still empty: overwriting a saved one would sign the plant's books for them.
                    username = if (it.username.isBlank()) name.uppercase() else it.username,
                )
            }
        }
    }

    fun setWsUrl(value: String) = _state.update { it.copy(wsUrl = value) }

    fun setUsername(value: String) = _state.update { it.copy(username = value) }

    fun setPassword(value: String) = _state.update { it.copy(password = value) }

    fun setReauthPassword(value: String) = _state.update { it.copy(reauthPassword = value) }

    fun clearMessage() = _state.update { it.copy(message = null, messageIsError = false) }

    /**
     * Stores what the form holds, and says so.
     *
     * A locked address keeps the stored one instead of the typed one: the field is disabled, so the only way a
     * different value could arrive here is a stale composition, and saving it would move every future launch.
     *
     * The press used to end in silence -- `isSaving` existed and was never written -- which on a screen whose
     * only other feedback is a probe leaves the operator unsure whether the credentials were kept at all. The
     * write is short, so what is shown is the outcome: a sentence when it worked and a different one when the
     * device refused, never a spinner that outlives the write.
     */
    fun save() {
        val current = _state.value
        if (current.isSaving) return
        // Cada trabajador cambia solo su propia credencial ERP, con reauth Trindade.
        val stored = store.load()
        val target = AeroSettings(
            wsUrl = if (current.permissions.canEditWsUrl) current.wsUrl else stored.wsUrl,
            username = current.username.trim(),
            // Vacío conserva la guardada sin haberla mostrado nunca; escrito la reemplaza.
            password = current.password.ifBlank { stored.password },
            userCode = current.userCode.trim(),
        )
        if (!target.ready) {
            _state.value = current.copy(
                message = UiText.of(R.string.admin_integration_incomplete),
                messageIsError = true,
            )
            return
        }
        if (current.reauthPassword.isEmpty()) {
            _state.value = current.copy(
                message = UiText.of(R.string.admin_integration_reauth_required),
                messageIsError = true,
            )
            return
        }
        _state.value = current.copy(isSaving = true, message = null, messageIsError = false)
        viewModelScope.launch {
            // Reautenticación antes de guardar en el almacén cifrado; sin confirmación no se escribe.
            val confirmed = authRepository.reauth(current.reauthPassword)
            if (!confirmed) {
                _state.value = _state.value.copy(
                    isSaving = false,
                    reauthPassword = "",
                    message = UiText.of(R.string.admin_integration_reauth_failed),
                    messageIsError = true,
                )
                return@launch
            }
            val server = aeroVaultApi?.let { api ->
                runCatchingCancellable {
                    api.save(
                        AeroVaultSettingsRequest(
                            wsUrl = target.wsUrl,
                            username = target.username,
                            currentPassword = current.reauthPassword,
                            password = current.password.ifBlank { null },
                        ),
                    )
                }.getOrNull()
            }
            val serverOk = aeroVaultApi == null || (server?.isSuccessful == true)
            val savedTarget = if (serverOk) {
                target.copy(vaultVersion = server?.body()?.vaultVersion ?: target.vaultVersion)
            } else {
                target
            }
            val failure = if (!serverOk) {
                IllegalStateException("vault save refused")
            } else {
                runCatching { store.save(savedTarget) }.exceptionOrNull()
            }
            _state.value = _state.value.copy(
                wsUrl = savedTarget.wsUrl,
                username = savedTarget.username,
                password = "",
                hasStoredPassword = failure == null && savedTarget.password.isNotEmpty(),
                reauthPassword = "",
                userCode = savedTarget.userCode,
                isConfigured = failure == null,
                isSaving = false,
                message = if (failure == null) {
                    UiText.of(R.string.admin_integration_saved)
                } else {
                    UiText.of(R.string.admin_integration_save_failed)
                },
                messageIsError = failure != null,
            )
        }
    }

    /** Borra solo la credencial propia de este dispositivo, tras reauth. */
    fun deleteCredential() {
        val current = _state.value
        if (current.isSaving) return
        if (current.reauthPassword.isEmpty()) {
            _state.value = current.copy(
                message = UiText.of(R.string.admin_integration_reauth_required),
                messageIsError = true,
            )
            return
        }
        _state.value = current.copy(isSaving = true, message = null, messageIsError = false)
        viewModelScope.launch {
            val confirmed = authRepository.reauth(current.reauthPassword)
            if (!confirmed) {
                _state.value = _state.value.copy(
                    isSaving = false,
                    reauthPassword = "",
                    message = UiText.of(R.string.admin_integration_reauth_failed),
                    messageIsError = true,
                )
                return@launch
            }
            val server = aeroVaultApi?.let { api ->
                runCatchingCancellable {
                    api.delete(AeroVaultSettingsDeleteRequest(currentPassword = current.reauthPassword))
                }.getOrNull()
            }
            val serverOk = aeroVaultApi == null || (server?.isSuccessful == true)
            val failure = if (!serverOk) {
                IllegalStateException("vault delete refused")
            } else {
                runCatching { store.clearCredential() }.exceptionOrNull()
            }
            _state.value = _state.value.copy(
                username = if (failure == null) "" else _state.value.username,
                password = "",
                userCode = if (failure == null) "" else _state.value.userCode,
                hasStoredPassword = failure != null && _state.value.hasStoredPassword,
                reauthPassword = "",
                isConfigured = failure != null && _state.value.isConfigured,
                isSaving = false,
                message = UiText.of(
                    if (failure == null) R.string.admin_integration_deleted
                    else R.string.admin_integration_save_failed,
                ),
                messageIsError = failure != null,
            )
        }
    }

    /**
     * Probes the plant with what the form holds, not with what is stored.
     *
     * Otherwise the operator would have to save an address they are still unsure about before finding out
     * whether it is right, and would then have to remember to undo it.
     */
    private val testAttempts = mutableListOf<Long>()

    fun test() {
        val current = _state.value
        if (current.isTesting) return
        val now = System.currentTimeMillis()
        testAttempts.removeAll { now - it > TEST_WINDOW_MS }
        if (testAttempts.size >= TEST_LIMIT) {
            _state.value = current.copy(
                message = UiText.of(R.string.admin_integration_test_rate_limited),
                messageIsError = true,
            )
            return
        }
        testAttempts += now
        val settings = AeroSettings(
            wsUrl = current.wsUrl,
            username = current.username.trim(),
            password = current.password.ifBlank { store.load().password },
            userCode = current.userCode.trim(),
        )
        _state.value = current.copy(isTesting = true, message = null, messageIsError = false)
        val normalized = settings.normalizedWsUrl

        viewModelScope.launch {
            val attempt = normalized?.let { address ->
                AeroAuditAttempt(event = AeroAudit.Event.TEST, destinationUrl = aeroEndpoint(address, "usuarios"))
            }
            if (attempt != null) audit.log(attempt.requested())
            val startedAt = System.currentTimeMillis()
            val diagnosis = reachability.diagnose(settings.wsUrl)
            // Only a reachable plant is probed. Preflight failures still close the recorded attempt.
            val answer = if (normalized == null || !settings.ready || !diagnosis.plantReachable) {
                null
            } else {
                client.testConnection(normalized, settings.username, settings.password)
            }
            val elapsed = System.currentTimeMillis() - startedAt
            if (attempt != null) recordProbe(attempt, settings, diagnosis, answer, elapsed)
            _state.value = _state.value.copy(
                isTesting = false,
                message = describe(diagnosis, answer),
                // Sólo una cosa es éxito: que el ERP haya contestado y aceptado. Un rechazo (401 y su familia)
                // también llega dentro de un `Answered`, y pintarlo de éxito decía «✅» sobre una senha mala:
                // el operario salía de la tarjeta creyendo que la integración funcionaba.
                messageIsError = !(answer is AeroErpClient.Probe.Answered && answer.test is AeroTestResult.Ok),
            )
        }
    }

    /**
     * Records the result of the same attempt that was logged before preflight.
     *
     * An attempt with no address to call is not written: the operator was told the form is incomplete, and a line
     * saying "a probe happened" about a probe that never left the phone is evidence of nothing. Every other
     * outcome is, including the ones where the network stopped it -- that line is what explains, later, why a
     * shift's launches found an unreachable plant while the phone said it had Wi-Fi.
     */
    private fun recordProbe(
        attempt: AeroAuditAttempt,
        settings: AeroSettings,
        diagnosis: AeroDiagnosis,
        answer: AeroErpClient.Probe?,
        elapsedMs: Long,
    ) {
        val (outcome, status, detail) = when {
            !settings.ready -> Triple("nao-configurado", null, null)
            !diagnosis.plantReachable ->
                Triple("sem-rede", null, "wifi=${diagnosis.wifiConnected} host=${diagnosis.hostReachable}")
            answer is AeroErpClient.Probe.Unreachable -> Triple("sem-resposta", null, answer.reason.name)
            answer is AeroErpClient.Probe.Answered -> when (val test = answer.test) {
                is AeroTestResult.Ok -> Triple("ok", 200, "user=${test.userName.ifBlank { test.userCode.toString() }}")
                is AeroTestResult.Failed -> Triple("recusado", 200, test.message)
            }
            else -> Triple("sem-resposta", null, null)
        }
        val errorCode = when {
            !settings.ready -> AeroFailureCode.NOT_CONFIGURED.auditCode
            !diagnosis.plantReachable -> diagnosis.failure()?.code?.auditCode
            answer is AeroErpClient.Probe.Unreachable -> answer.reason.toFailure().code.auditCode
            answer is AeroErpClient.Probe.Answered && answer.test is AeroTestResult.Failed ->
                AeroFailureCode.ERP_REFUSED.auditCode
            else -> null
        }
        viewModelScope.launch {
            audit.log(
                attempt.result(
                    detail = listOfNotNull(outcome, detail?.trim()?.takeIf { it.isNotEmpty() })
                        .joinToString(" · "),
                    httpStatus = status,
                    durationMs = elapsedMs,
                    error = errorCode,
                ),
            )
        }
    }
}

/**
 * The one sentence a probe earns, as the resource the screen resolves.
 *
 * The network half comes from [AeroDiagnosis.failure] and the transport half from [AeroFailure.describe], so
 * the panel says exactly what the table says for the same problem. What is left here is the part that is only
 * true of a probe: it answered, and the plant named the user the credentials belong to.
 */
private fun describe(
    diagnosis: AeroDiagnosis,
    answer: AeroErpClient.Probe?,
): UiText {
    diagnosis.failure()?.let { return it.describe() }
    answer ?: return AeroFailure(AeroFailureCode.NOT_CONFIGURED).describe()

    return when (answer) {
        is AeroErpClient.Probe.Unreachable -> answer.reason.toFailure().describe()
        is AeroErpClient.Probe.Answered -> when (val test = answer.test) {
            is AeroTestResult.Ok ->
                UiText.of(R.string.admin_integration_probe_ok, test.userName.ifBlank { test.userCode.toString() })
            // The server's own refusal is already a sentence: it names the field the plant did not accept, and
            // a generic replacement would throw away the only explanation the operator has.
            is AeroTestResult.Failed ->
                AeroFailure(AeroFailureCode.ERP_REFUSED, test.message).describe()
        }
    }
}

/** `MutableStateFlow.update` without the import gymnastics in every setter. */
private inline fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}

private const val TEST_LIMIT = 10
private const val TEST_WINDOW_MS = 15 * 60_000L
