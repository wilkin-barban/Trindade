package com.trindade.app.auth

import com.trindade.app.network.AuthApi
import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import retrofit2.Response

class LogoutClearsLocalStateTest {

    private class FakeTokenStore : TokenStore {
        var access: String? = "access"
        var refresh: String? = "refresh"
        var user: Int? = 7
        override fun accessToken(): String? = access
        override fun refreshToken(): String? = refresh
        override fun save(accessToken: String, refreshToken: String) {
            access = accessToken
            refresh = refreshToken
        }
        override fun clear() {
            access = null
            refresh = null
            user = null
        }
        override fun userId(): Int? = user
        override fun saveUserId(userId: Int) { user = userId }
        override fun role(): String? = "Administrador"
        override fun saveRole(role: String) = Unit
    }

    private fun api(): AuthApi = Proxy.newProxyInstance(
        javaClass.classLoader,
        arrayOf(AuthApi::class.java),
    ) { _, method, _ ->
        when (method.name) {
            "logout" -> Response.success<Unit>(null)
            else -> error("unused: ${method.name}")
        }
    } as AuthApi

    @Test
    fun `logout clears local credential state while the session owner is still known`() = runBlocking {
        val tokens = FakeTokenStore()
        var ownerAtClean: Int? = null
        val repository = AuthRepository(
            api = api(),
            tokenStore = tokens,
            json = Json { ignoreUnknownKeys = true },
            localStateCleaner = SessionLocalStateCleaner { ownerAtClean = tokens.userId() },
        )
        repository.logout()
        assertEquals(7, ownerAtClean)
        assertNull(tokens.accessToken())
        assertNull(tokens.userId())
    }

    @Test
    fun `forgetting a session also clears local credential state`() {
        val tokens = FakeTokenStore()
        var cleaned = false
        val repository = AuthRepository(
            api = api(),
            tokenStore = tokens,
            json = Json { ignoreUnknownKeys = true },
            localStateCleaner = SessionLocalStateCleaner { cleaned = true },
        )
        repository.forgetSession()
        assertEquals(true, cleaned)
        assertNull(tokens.accessToken())
    }
}
