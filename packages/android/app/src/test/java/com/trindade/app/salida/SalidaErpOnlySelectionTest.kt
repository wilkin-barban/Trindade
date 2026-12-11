package com.trindade.app.salida

import com.trindade.app.contract.models.SalidaErpOnlyResponse
import com.trindade.app.contract.models.SalidaErpOnlyResponseSeatsInner
import java.math.BigDecimal
import org.junit.Assert.assertEquals
import org.junit.Test

class SalidaErpOnlySelectionTest {
    private val seat = SalidaErpOnlyResponseSeatsInner(123, "001673", "GORDURA", BigDecimal("5"), "JAIME")

    @Test
    fun `a response from another date is not displayed`() {
        assertEquals(emptyList<SalidaErpOnlyResponseSeatsInner>(), salidaErpOnlySeats("2026-12-10", SalidaErpOnlyResponse("2026-12-09", listOf(seat))))
    }

    @Test
    fun `an empty response has no section`() {
        assertEquals(emptyList<SalidaErpOnlyResponseSeatsInner>(), salidaErpOnlySeats("2026-12-10", SalidaErpOnlyResponse("2026-12-10", emptyList())))
    }

    @Test
    fun `a response for the selected date displays its seats`() {
        assertEquals(listOf(seat), salidaErpOnlySeats("2026-12-10", SalidaErpOnlyResponse("2026-12-10", listOf(seat))))
    }
}
