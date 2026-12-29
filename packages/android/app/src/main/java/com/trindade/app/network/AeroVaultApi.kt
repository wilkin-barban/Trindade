package com.trindade.app.network

import com.trindade.app.contract.models.AeroVaultCredentialSync
import com.trindade.app.contract.models.AeroVaultSettings
import com.trindade.app.contract.models.AeroVaultSettingsDeleteRequest
import com.trindade.app.contract.models.AeroVaultSettingsRequest
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.HTTP
import retrofit2.http.PUT

/** Vault ERP propio: sync al teléfono y guardado/borrado de la credencial propia. */
interface AeroVaultApi {
    @GET("api/integration/aero/settings/credential")
    suspend fun credential(): Response<AeroVaultCredentialSync>

    @PUT("api/integration/aero/settings")
    suspend fun save(@Body body: AeroVaultSettingsRequest): Response<AeroVaultSettings>

    @HTTP(method = "DELETE", path = "api/integration/aero/settings", hasBody = true)
    suspend fun delete(@Body body: AeroVaultSettingsDeleteRequest): Response<Unit>
}
