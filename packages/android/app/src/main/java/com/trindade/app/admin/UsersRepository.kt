package com.trindade.app.admin

import com.trindade.app.contract.models.AdminUserResponse
import com.trindade.app.contract.models.AdminUserResponseUser
import com.trindade.app.contract.models.AdminUserHistoryCounts
import com.trindade.app.contract.models.CreateAdminUserRequest
import com.trindade.app.contract.models.UpdateAdminUserRequest
import com.trindade.app.network.AdminApi
import com.trindade.app.network.runCatchingCancellable
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.Response

/** A failed read is null, not an empty list; write refusals keep their HTTP status. */
@Singleton
class UsersRepository @Inject constructor(private val api: AdminApi) {
    suspend fun users(): List<AdminUserResponseUser>? =
        runCatchingCancellable { api.users() }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body()?.users

    suspend fun create(body: CreateAdminUserRequest): UserWriteResult = write {
        // The generated numeric enum encodes as a string, but the backend schema requires a JSON number.
        val fields = Json.encodeToJsonElement(CreateAdminUserRequest.serializer(), body).jsonObject.toMutableMap()
        // La contraseña la genera el servidor: este cliente no propone ninguna, y quitar la clave
        // acá hace que ningún llamador pueda colar una elegida en el alta.
        fields.remove("password")
        fields["role_id"] = JsonPrimitive(body.roleId.value)
        api.createUser(JsonObject(fields))
    }

    suspend fun update(id: Int, body: UpdateAdminUserRequest): UserWriteResult = write {
        // The generated numeric enum encodes as a string, but the backend schema requires a JSON number.
        // La contraseña nunca viaja en el PATCH: en el servidor su sola presencia significa
        // «restablecer», y restablecer es el endpoint propio, con su confirmación y su temporal.
        val fields = Json.encodeToJsonElement(UpdateAdminUserRequest.serializer(), body).jsonObject.toMutableMap()
        fields.remove("password")
        body.roleId?.let { fields["role_id"] = JsonPrimitive(it.value) }
        body.isActive?.let { fields["is_active"] = JsonPrimitive(it.value) }
        api.updateUser(id, JsonObject(fields))
    }

    /** Restablece la contraseña de otro usuario: la temporal vuelve en [UserWriteResult.Saved]. */
    suspend fun resetUserPassword(id: Int): UserWriteResult = write { api.resetUserPassword(id) }

    suspend fun delete(id: Int): UserWriteResult {
        val response = runCatchingCancellable { api.deleteUser(id) }.getOrNull()
            ?: return UserWriteResult.Unreachable
        if (response.isSuccessful) return UserWriteResult.Saved()
        // El cuerpo del rechazo trae la verdad cuando existe: con historia el servidor responde
        // 400 USER_HAS_HISTORY con los conteos, y descartarlo dejaba solo un genérico sin causa.
        return parseRefused(response.code(), response.errorBody()?.string())
    }

    /**
     * Exclusión definitiva: mismo patrón que [delete] — el rechazo conserva su código
     * (`USER_MUST_BE_DEACTIVATED` cuando la cuenta sigue activa) vía [parseRefused].
     */
    suspend fun deleteDefinitive(id: Int): UserWriteResult {
        val response = runCatchingCancellable { api.deleteUserDefinitive(id) }.getOrNull()
            ?: return UserWriteResult.Unreachable
        if (response.isSuccessful) return UserWriteResult.Saved()
        return parseRefused(response.code(), response.errorBody()?.string())
    }

    companion object {
        const val USER_HAS_HISTORY_CODE = "USER_HAS_HISTORY"
        const val USER_MUST_BE_DEACTIVATED_CODE = "USER_MUST_BE_DEACTIVATED"

        /**
         * Lee el cuerpo de error de un DELETE rechazado. Sin cuerpo, sin JSON o sin el código
         * USER_HAS_HISTORY, el rechazo queda genérico: el detalle solo se afirma cuando el
         * servidor lo escribió, nunca se inventa en el cliente.
         */
        fun parseRefused(status: Int, errorBody: String?): UserWriteResult.Refused {
            if (errorBody.isNullOrBlank()) return UserWriteResult.Refused(status)
            val root = runCatching { Json.parseToJsonElement(errorBody).jsonObject }.getOrNull()
                ?: return UserWriteResult.Refused(status)
            val code = root["code"]?.jsonPrimitive?.contentOrNull
            if (code != USER_HAS_HISTORY_CODE) return UserWriteResult.Refused(status, code = code)
            val counts = root["history_counts"]?.let { element ->
                runCatching { Json.decodeFromJsonElement<AdminUserHistoryCounts>(element) }.getOrNull()
            }
            return UserWriteResult.Refused(status, code = code, historyCounts = counts)
        }
    }

    private suspend fun write(call: suspend () -> Response<AdminUserResponse>): UserWriteResult {
        val response = runCatchingCancellable { call() }.getOrNull()
            ?: return UserWriteResult.Unreachable
        if (!response.isSuccessful) return UserWriteResult.Refused(response.code())
        val body = response.body() ?: return UserWriteResult.Unreachable
        return UserWriteResult.Saved(user = body.user, temporaryPassword = body.temporaryPassword)
    }
}

sealed interface UserWriteResult {
    /**
     * La escritura se hizo. [temporaryPassword] solo viene en el alta y en el restablecimiento, y
     * es de un solo uso: el servidor no la vuelve a mostrar, así que quien la recibe la entrega o
     * la pierde.
     */
    data class Saved(
        val user: AdminUserResponseUser? = null,
        val temporaryPassword: String? = null,
    ) : UserWriteResult
    /**
     * [code] e [historyCounts] solo vienen cuando el cuerpo del rechazo los trajo (hoy, el
     * DELETE de un usuario con historia); en cualquier otro rechazo quedan nulos y manda el
     * mensaje genérico de siempre.
     */
    data class Refused(
        val status: Int,
        val code: String? = null,
        val historyCounts: AdminUserHistoryCounts? = null,
    ) : UserWriteResult
    data object Unreachable : UserWriteResult
}

typealias UsersWriteResult = UserWriteResult
