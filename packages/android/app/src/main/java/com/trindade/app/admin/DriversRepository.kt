package com.trindade.app.admin

import com.trindade.app.contract.models.AdminDriverHistoryCounts
import com.trindade.app.contract.models.AdminDriverResponse
import com.trindade.app.contract.models.AdminDriverResponseDriver
import com.trindade.app.contract.models.CreateAdminDriverRequest
import com.trindade.app.contract.models.UpdateAdminDriverRequest
import com.trindade.app.network.AdminApi
import com.trindade.app.network.runCatchingCancellable
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.Response

/** A failed read is null, not an empty list; write refusals keep their HTTP status. */
@Singleton
class DriversRepository @Inject constructor(private val api: AdminApi) {
    suspend fun drivers(): List<AdminDriverResponseDriver>? =
        runCatchingCancellable { api.drivers() }.getOrNull()
            ?.takeIf { it.isSuccessful }?.body()?.drivers

    suspend fun create(body: CreateAdminDriverRequest): DriverWriteResult =
        write { api.createDriver(body) }

    suspend fun update(id: Int, body: UpdateAdminDriverRequest): DriverWriteResult = write {
        // The generated numeric enum encodes as a string, but the backend schema requires a JSON number.
        val fields = Json.encodeToJsonElement(UpdateAdminDriverRequest.serializer(), body).jsonObject.toMutableMap()
        body.isActive?.let { fields["is_active"] = JsonPrimitive(it.value) }
        // The number is the one field a save may set to null on purpose: the endpoint reads an absent key
        // as "leave it alone" and a null as "remove it", and an operator who emptied the field is asking
        // for the second. The form sends that emptied field as an empty string, which no number is, so
        // the two intentions stay apart.
        body.phone?.let { fields["phone"] = if (it.isEmpty()) JsonNull else JsonPrimitive(it) }
        api.updateDriver(id, JsonObject(fields))
    }

    suspend fun delete(id: Int): DriverDeleteResult {
        val response = runCatchingCancellable { api.deleteDriver(id) }.getOrNull()
            ?: return DriverDeleteResult.Unreachable
        if (response.isSuccessful) return DriverDeleteResult.Deleted
        // El cuerpo del rechazo trae la verdad cuando existe: con historia el servidor responde
        // 400 DRIVER_HAS_HISTORY con los conteos, y para un motorista de la casa en manos de un
        // trabajador, 403 DRIVER_CASA_ADMIN_ONLY. Descartarlo dejaba solo un genérico sin causa.
        return parseRefused(response.code(), response.errorBody()?.string())
    }

    companion object {
        const val DRIVER_HAS_HISTORY_CODE = "DRIVER_HAS_HISTORY"
        const val DRIVER_CASA_ADMIN_ONLY_CODE = "DRIVER_CASA_ADMIN_ONLY"

        /**
         * Lee el cuerpo de error de un DELETE rechazado. Sin cuerpo, sin JSON o sin código, el
         * rechazo queda genérico: el detalle solo se afirma cuando el servidor lo escribió,
         * nunca se inventa en el cliente.
         */
        fun parseRefused(status: Int, errorBody: String?): DriverDeleteResult.Refused {
            if (errorBody.isNullOrBlank()) return DriverDeleteResult.Refused(status)
            val root = runCatching { Json.parseToJsonElement(errorBody).jsonObject }.getOrNull()
                ?: return DriverDeleteResult.Refused(status)
            val code = root["code"]?.jsonPrimitive?.contentOrNull
            val counts = if (code == DRIVER_HAS_HISTORY_CODE) {
                root["history_counts"]?.let { element ->
                    runCatching { Json.decodeFromJsonElement<AdminDriverHistoryCounts>(element) }.getOrNull()
                }
            } else {
                null
            }
            return DriverDeleteResult.Refused(status, code = code, historyCounts = counts)
        }
    }

    private suspend fun write(call: suspend () -> Response<AdminDriverResponse>): DriverWriteResult {
        val response = runCatchingCancellable { call() }.getOrNull()
            ?: return DriverWriteResult.Unreachable
        if (!response.isSuccessful) return DriverWriteResult.Refused(response.code())
        return response.body()?.driver?.let(DriverWriteResult::Saved) ?: DriverWriteResult.Unreachable
    }
}

sealed interface DriverWriteResult {
    data class Saved(val driver: AdminDriverResponseDriver) : DriverWriteResult
    data class Refused(val status: Int) : DriverWriteResult
    data object Unreachable : DriverWriteResult
}

sealed interface DriverDeleteResult {
    data object Deleted : DriverDeleteResult

    /**
     * [code] e [historyCounts] solo vienen cuando el cuerpo del rechazo los trajo (el bloqueo
     * por historia y el de rol de la casa); en cualquier otro rechazo quedan nulos y manda el
     * mensaje genérico de siempre.
     */
    data class Refused(
        val status: Int,
        val code: String? = null,
        val historyCounts: AdminDriverHistoryCounts? = null,
    ) : DriverDeleteResult

    data object Unreachable : DriverDeleteResult
}
