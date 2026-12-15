package com.trindade.app.salida

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * El viaje Salida como intención (Fase 2).
 *
 * El cuerpo `saidasitem` lo construye el servidor y viaja verbatim; este cliente solo corta los
 * itemIds en viajes de hasta ocho que el claim acepta. Ya no hay constructor local que sostener.
 */
class SalidaErpPayloadTest {

    @Test
    fun `trips carry eight item ids at most, in movement order`() {
        val trips = SalidaErpPayload.trips((1..19).toList())

        assertEquals(listOf(8, 8, 3), trips.map { it.size })
        assertEquals((1..19).toList(), trips.flatten())
    }

    @Test
    fun `an empty intention makes no trip`() {
        assertEquals(emptyList<List<Int>>(), SalidaErpPayload.trips(emptyList()))
    }
}
