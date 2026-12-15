package com.trindade.app.salida

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * La cola de la baja que todavía no llegó al ERP.
 *
 * Fase 2: guarda itemIds y attempts, nunca payloads. Una cola legacy con payloads se decodifica
 * solo por códigos de producto; los cuerpos se descartan y jamás se reenvían.
 */
class SalidaOutboxTest {

    @Test
    fun `the queue survives a round trip with item ids, attempts and date`() {
        val outbox = SalidaOutbox(
            movementId = 42,
            date = "2026-11-18",
            itemIds = listOf(10, 11, 12),
            attemptId = "attempt-1",
            readAttemptId = "read-1",
        )

        val decoded = SalidaOutboxStore.decode(SalidaOutboxStore.encode(outbox))

        assertEquals(outbox, decoded)
        assertEquals(3, decoded?.pendingCount)
    }

    @Test
    fun `a legacy payload queue decodes only product codes of unconfirmed trips`() {
        val legacy = """
            {"movementId":7,"date":"2026-11-18","done":1,"trips":[
              [{"PRO_COD":"001357","PRO_QTD":2000}],
              [{"PRO_COD":"001900","PRO_QTD":300},{"PRO_COD":"001673","PRO_QTD":500}]
            ]}
        """.trimIndent()

        val decoded = SalidaOutboxStore.decode(legacy)

        assertEquals(listOf("001900", "001673"), decoded?.legacyProductCodes)
        assertEquals(emptyList<Int>(), decoded?.itemIds)
        assertEquals(2, decoded?.pendingCount)
        // Al re-guardar, ningún payload legacy vuelve al disco.
        val encoded = SalidaOutboxStore.encode(decoded!!)
        assertTrue(!encoded.contains("PRO_QTD"))
        assertTrue(encoded.contains("legacyProductCodes"))
    }

    @Test
    fun `a corrupt queue reads as nothing pending instead of breaking the launch`() {
        assertNull(SalidaOutboxStore.decode("{not json"))
        assertNull(SalidaOutboxStore.decode(""))
        assertNull(SalidaOutboxStore.decode("""{"movementId": null}"""))
    }

    @Test
    fun `dropping a confirmed trip leaves the rest queued`() {
        val first = SalidaOutbox(
            movementId = 9,
            date = "2026-11-18",
            itemIds = (1..10).toList(),
        )

        val second = first.copy(itemIds = first.itemIds.drop(8))
        assertEquals(listOf(9, 10), second.itemIds)
        assertTrue(!second.isComplete)
        assertTrue(second.copy(itemIds = emptyList()).isComplete)
    }
}
