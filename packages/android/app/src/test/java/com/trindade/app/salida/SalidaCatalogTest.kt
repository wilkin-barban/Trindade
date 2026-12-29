package com.trindade.app.salida

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * El catálogo y lo que viaja al ERP.
 *
 * El número de productos, el orden de los bloques y la forma de los documentos son un contrato con la
 * planta: la web los manda así desde la primera baja y el ERP rechaza cualquier variación. Un cambio acá
 * sin cambiar la web deja a los dos clientes contando cosas distintas.
 */
class SalidaCatalogTest {

    @Test
    fun `the catalogue is the nineteen products, eleven three five`() {
        assertEquals(19, SalidaCatalog.products.size)
        assertEquals(11, SalidaCatalog.inBlock(SalidaCatalog.BLOCK_EMBALAGENS).size)
        assertEquals(3, SalidaCatalog.inBlock(SalidaCatalog.BLOCK_BOBINAS).size)
        assertEquals(5, SalidaCatalog.inBlock(SalidaCatalog.BLOCK_MATERIA_PRIMA).size)

        // El orden que dibuja la pantalla: el primero y el último son los de la web.
        assertEquals("1357", SalidaCatalog.products.first().code)
        assertEquals("1673", SalidaCatalog.products.last().code)
        // La lista de la web excluye 1040, 1474 y 1473, y 1673 aparece una sola vez.
        for (excluded in listOf("1040", "1474", "1473")) {
            assertNull(SalidaCatalog.product(excluded))
        }
        assertEquals(1, SalidaCatalog.products.count { it.code == "1673" })
    }

    @Test
    fun `four digits on screen, six towards the ERP`() {
        assertEquals("1357", SalidaCatalog.displayCode("1357"))
        assertEquals("001357", SalidaCatalog.erpCode("1357"))
        assertEquals("000039", SalidaCatalog.erpCode("39"))
        // La cantidad se escribe en unidades y viaja por cien.
        assertEquals(20, SalidaCatalog.quantity(" 20 "))
        assertEquals(0, SalidaCatalog.quantity("0"))
        assertEquals(0, SalidaCatalog.quantity("-3"))
        assertEquals(0, SalidaCatalog.quantity("2.5"))
        assertEquals(0, SalidaCatalog.quantity("abc"))
        assertEquals(2000, SalidaCatalog.erpQuantity(20))
    }

    @Test
    fun `a selection totals its units without building erp documents`() {
        val selection = SalidaSelection(
            listOf(
                SalidaLine("1357", 20),
                SalidaLine("1900", 3),
                SalidaLine("1673", 5),
            ),
        )

        assertEquals(3, selection.lines.size)
        assertEquals(28, selection.totalUnits)
    }

    @Test
    fun `a trip carries eight item ids at most`() {
        val trips = SalidaErpPayload.trips((1..19).toList())

        assertEquals(3, trips.size)
        assertEquals(listOf(8, 8, 3), trips.map { it.size })
    }
}
