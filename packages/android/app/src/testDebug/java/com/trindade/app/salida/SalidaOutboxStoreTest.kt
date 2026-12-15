package com.trindade.app.salida

import android.content.Context
import androidx.core.content.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment

@RunWith(AndroidJUnit4::class)
class SalidaOutboxStoreTest {

    private lateinit var context: Context
    private lateinit var store: SalidaOutboxStore

    @Before
    fun setUp() {
        context = RuntimeEnvironment.getApplication()
        context.getSharedPreferences("trindade_salida_outbox", Context.MODE_PRIVATE)
            .edit(commit = true) { clear() }
        store = SalidaOutboxStore(context)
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
    fun `loadFor and clearFor remain compatible with legacy pending key`() {
        val legacy = SalidaOutbox(movementId = 9, date = "2026-11-25", itemIds = listOf(91))
        context.getSharedPreferences("trindade_salida_outbox", Context.MODE_PRIVATE)
            .edit(commit = true) { putString("pending", SalidaOutboxStore.encode(legacy)) }

        assertEquals(9, store.load()?.movementId)
        assertEquals(9, store.loadFor(9)?.movementId)
        assertNull(store.loadFor(10))

        store.clearFor(9)
        assertNull(store.loadFor(9))
        assertNull(store.load())
    }

    @Test
    fun `legacy pending key survives unrelated movement save and clearFor, and migrates when its own movement saves`() {
        val legacy9 = SalidaOutbox(movementId = 9, date = "2026-11-25", itemIds = listOf(91))
        val prefs = context.getSharedPreferences("trindade_salida_outbox", Context.MODE_PRIVATE)
        prefs.edit(commit = true) { putString("pending", SalidaOutboxStore.encode(legacy9)) }

        store.save(SalidaOutbox(movementId = 12, date = "2026-11-26", itemIds = listOf(121)))
        assertNotNull(store.loadFor(9))
        assertNotNull(store.loadFor(12))

        store.clearFor(999)
        assertNotNull(store.loadFor(9))
        assertNotNull(store.loadFor(12))

        val updated9 = legacy9.copy(itemIds = listOf(91, 92))
        store.save(updated9)
        assertNull(prefs.getString("pending", null))
        assertEquals(listOf(91, 92), store.loadFor(9)?.itemIds)
        assertNotNull(store.loadFor(12))
    }
}
