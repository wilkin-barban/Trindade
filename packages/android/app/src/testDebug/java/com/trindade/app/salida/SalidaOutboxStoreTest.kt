package com.trindade.app.salida

import android.content.Context
import androidx.core.content.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.auth.TokenStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment

@RunWith(AndroidJUnit4::class)
class SalidaOutboxStoreTest {

    private class FakeTokenStore(var user: Int? = 7) : TokenStore {
        override fun accessToken(): String? = "access"
        override fun refreshToken(): String? = "refresh"
        override fun role(): String? = "Trabajador"
        override fun save(accessToken: String, refreshToken: String) = Unit
        override fun saveRole(role: String) = Unit
        override fun clear() { user = null }
        override fun userId(): Int? = user
        override fun saveUserId(userId: Int) { user = userId }
    }

    private lateinit var context: Context
    private lateinit var tokens: FakeTokenStore
    private lateinit var store: SalidaOutboxStore

    @Before
    fun setUp() {
        context = RuntimeEnvironment.getApplication()
        context.getSharedPreferences("trindade_salida_outbox", Context.MODE_PRIVATE)
            .edit(commit = true) { clear() }
        tokens = FakeTokenStore()
        store = SalidaOutboxStore(context, tokens)
    }

    @Test
    fun `saves and loads separate outboxes per movementId without overwriting`() {
        val first = SalidaOutbox(movementId = 12, date = "2026-11-26", itemIds = listOf(121))
        val second = SalidaOutbox(movementId = 13, date = "2026-11-26", itemIds = listOf(131))

        store.save(first)
        store.save(second)

        assertEquals(listOf(121), store.loadFor(12)?.itemIds)
        assertEquals(listOf(131), store.loadFor(13)?.itemIds)

        store.clearFor(12)
        assertNull(store.loadFor(12))
        assertNotNull(store.loadFor(13))
    }

    @Test
    fun `another user neither reads nor inherits the outbox`() {
        store.save(SalidaOutbox(movementId = 12, date = "2026-11-26", itemIds = listOf(121)))

        tokens.user = 8
        assertNull(store.loadFor(12))
        assertNull(store.load())

        tokens.user = null
        assertNull(store.loadFor(12))

        tokens.user = 7
        assertEquals(listOf(121), store.loadFor(12)?.itemIds)
    }

    @Test
    fun `legacy unnamespaced outbox is discarded, never inherited`() {
        val legacy = SalidaOutbox(movementId = 9, date = "2026-11-25", itemIds = listOf(91))
        val prefs = context.getSharedPreferences("trindade_salida_outbox", Context.MODE_PRIVATE)
        prefs.edit(commit = true) { putString("pending", SalidaOutboxStore.encode(legacy)) }

        assertNull(store.load())
        assertNull(store.loadFor(9))
        assertNull(prefs.getString("pending", null))
    }
}
