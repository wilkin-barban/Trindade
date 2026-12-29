package com.trindade.app.aero

import com.trindade.app.contract.models.AeroVaultCredentialSync
import com.trindade.app.contract.models.AeroVaultSettings
import com.trindade.app.contract.models.AeroVaultSettingsDeleteRequest
import com.trindade.app.contract.models.AeroVaultSettingsRequest
import com.trindade.app.network.AeroVaultApi
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Response

class AeroCredentialSyncTest {
    private class FakeStore(var settings: AeroSettings) : AeroSettingsPort {
        override fun load(): AeroSettings = settings
        override fun save(settings: AeroSettings) {
            this.settings = settings
        }
        override fun isConfigured(): Boolean = settings.password.isNotEmpty()
        override fun syncedAt(date: String): String? = null
        override fun markSynced(date: String, at: String) = Unit
        override fun clearCredential() {
            settings = AeroSettings(wsUrl = settings.wsUrl)
        }
    }

    private class FakeApi(var body: AeroVaultCredentialSync) : AeroVaultApi {
        override suspend fun credential(): Response<AeroVaultCredentialSync> = Response.success(body)
        override suspend fun save(body: AeroVaultSettingsRequest): Response<AeroVaultSettings> =
            throw UnsupportedOperationException()
        override suspend fun delete(body: AeroVaultSettingsDeleteRequest): Response<Unit> =
            throw UnsupportedOperationException()
    }

    @Test
    fun `admin placed credential replaces local on sync`() = runBlocking {
        val store = FakeStore(AeroSettings(username = "OLD", password = "old", vaultVersion = 1))
        val api = FakeApi(
            AeroVaultCredentialSync(
                configured = true,
                wsUrl = "http://192.168.25.250:1453/api",
                username = "JAIME",
                password = "senha-admin",
                vaultVersion = 2,
                updatedAt = "2026-12-16T11:00:00.000Z",
            ),
        )
        AeroCredentialSync(api, store).sync()
        assertEquals("JAIME", store.settings.username)
        assertEquals("senha-admin", store.settings.password)
        assertEquals(2, store.settings.vaultVersion)
    }

    @Test
    fun `admin deleted credential clears local on sync`() = runBlocking {
        val store = FakeStore(AeroSettings(username = "JAIME", password = "senha-admin", vaultVersion = 2))
        val api = FakeApi(
            AeroVaultCredentialSync(
                configured = false,
                wsUrl = null,
                username = null,
                password = null,
                vaultVersion = null,
                updatedAt = null,
            ),
        )
        AeroCredentialSync(api, store).sync()
        assertTrue(store.settings.username.isEmpty())
        assertTrue(store.settings.password.isEmpty())
    }
}
