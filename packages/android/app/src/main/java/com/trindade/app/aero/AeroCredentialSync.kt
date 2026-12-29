package com.trindade.app.aero

import com.trindade.app.auth.AeroCredentialSyncer
import com.trindade.app.network.AeroVaultApi
import com.trindade.app.network.runCatchingCancellable
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Sincroniza la credencial Aero32 propia desde el vault servidor.
 *
 * El admin puede colocarla/cambiarla/borrarla en web; este sync la reemplaza o
 * limpia en el almacén cifrado local namespaced por usuario. Nunca se loguea
 * ni se muestra: solo entra a [AeroSettingsStore].
 */
@Singleton
class AeroCredentialSync @Inject constructor(
    private val api: AeroVaultApi,
    private val store: AeroSettingsPort,
) : AeroCredentialSyncer {
    override suspend fun sync() {
        val response = runCatchingCancellable { api.credential() }.getOrNull() ?: return
        if (!response.isSuccessful) return
        val body = response.body() ?: return
        if (!body.configured) {
            store.clearCredential()
            return
        }
        val wsUrl = body.wsUrl ?: return
        val username = body.username ?: return
        val password = body.password ?: return
        val current = store.load()
        store.save(
            AeroSettings(
                wsUrl = wsUrl,
                username = username,
                password = password,
                userCode = current.userCode,
                vaultVersion = body.vaultVersion,
            ),
        )
    }
}
