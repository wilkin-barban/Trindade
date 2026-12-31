package com.trindade.app.assai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The order rule, tested where it can be tested: as arithmetic and as text.
 *
 * The unit that matters is the box. An order that does not close whole boxes would reach the gate as a
 * number nobody packed, so the rule refuses it instead of rounding it.
 */
class AssaiOrderTest {

    @Test
    fun `the catalogue carries the eight products and their boxes per box, and Quadrada is absent`() {
        assertEquals(8, ASSAI_PRODUCTS.size)
        assertFalse("Quadrada deve ser removida", ASSAI_PRODUCTS.any { it.name == "Quadrada" })

        val expected = listOf(
            AssaiProduct("Nhoque 1kg", 15),
            AssaiProduct("Disco 200g", 80),
            AssaiProduct("Disco 400g", 50),
            AssaiProduct("Disco 500g", 40),
            AssaiProduct("Lasanha", 45),
            AssaiProduct("Rolo 500g", 30),
            AssaiProduct("Rolo 1kg", 24),
            AssaiProduct("Rolo 2kg", 10),
        )
        assertEquals(expected, ASSAI_PRODUCTS)
    }

    @Test
    fun `a quantity that closes whole boxes is exact, and one that does not is not`() {
        val lines = assaiLines(mapOf("Nhoque 1kg" to "30", "Disco 200g" to "20"))
        assertTrue(lines.first { it.product == "Nhoque 1kg" }.exact)
        assertEquals(2, lines.first { it.product == "Nhoque 1kg" }.boxes)
        assertFalse(lines.first { it.product == "Disco 200g" }.exact)
    }

    @Test
    fun `nothing typed is not a mistake, and text is`() {
        val vacio = assaiLines(emptyMap()).first { it.product == "Nhoque 1kg" }
        assertTrue(vacio.valid)
        assertTrue(vacio.exact)
        assertFalse(vacio.filled)

        val texto = assaiLines(mapOf("Nhoque 1kg" to "abc")).first { it.product == "Nhoque 1kg" }
        assertFalse(texto.valid)
        assertFalse(texto.exact)
        assertTrue(assaiHasError(assaiLines(mapOf("Nhoque 1kg" to "abc"))))
    }

    @Test
    fun `the total adds the boxes of what can be served, and only that`() {
        val lines = assaiLines(mapOf("Nhoque 1kg" to "30", "Rolo 2kg" to "20", "Disco 200g" to "20"))
        assertEquals(4, assaiTotalBoxes(lines))
    }

    @Test
    fun `the message carries one line per product and the total at the end`() {
        val mensaje = assaiMessage(assaiLines(mapOf("Nhoque 1kg" to "30", "Rolo 2kg" to "20")))
        assertTrue(mensaje.contains("Nhoque 1kg: 2 caixas"))
        assertTrue(mensaje.contains("Rolo 2kg: 2 caixas"))
        assertTrue(mensaje.contains("Total: 4 caixas"))
        assertFalse(mensaje.contains(" und"))
    }

    @Test
    fun `an empty order says so instead of travelling empty`() {
        assertTrue(assaiMessage(assaiLines(emptyMap())).contains("Nenhum produto"))
    }

    @Test
    fun `the message includes weekday when provided`() {
        val lines = assaiLines(mapOf("Nhoque 1kg" to "30"))
        val comDia = assaiMessage(lines, "Sexta-feira")
        assertTrue(comDia.startsWith("🛒 Pedido Assaí Sexta-feira\n"))

        val semDia = assaiMessage(lines, null)
        assertTrue(semDia.startsWith("🛒 Pedido Assaí\n"))

        val comBranco = assaiMessage(lines, "   ")
        assertTrue(comBranco.startsWith("🛒 Pedido Assaí\n"))

        val vazioComDia = assaiMessage(assaiLines(emptyMap()), "Quinta-feira")
        assertEquals("🛒 Pedido Assaí Quinta-feira\nNenhum produto com quantidade informada.", vazioComDia)
    }

    @Test
    fun `the allowed weekdays list is strictly defined`() {
        assertEquals(listOf("Terça-feira", "Quinta-feira", "Sexta-feira", "Sábado"), ASSAI_WEEKDAYS)
    }

    @Test
    fun `a quantity below one box is an error and shows its warning after leaving`() {
        val zeroLines = assaiLines(mapOf("Nhoque 1kg" to "0"))
        val zero = zeroLines.first { it.product == "Nhoque 1kg" }
        assertFalse(zero.valid)
        assertFalse(zero.exact)
        assertTrue(assaiHasError(zeroLines))

        val belowLines = assaiLines(mapOf("Nhoque 1kg" to "10"))
        val below = belowLines.first { it.product == "Nhoque 1kg" }
        assertFalse(below.exact)
        assertTrue("10 unidades no cierra una caja de 15", assaiHasError(belowLines))
        assertEquals(
            listOf("Nhoque 1kg"),
            assaiVisibleErrors(belowLines, blurred = setOf("Nhoque 1kg"), focused = null),
        )

        val oneBox = assaiLines(mapOf("Nhoque 1kg" to "15")).first { it.product == "Nhoque 1kg" }
        assertTrue(oneBox.exact)
        assertEquals(1, oneBox.boxes)
    }

    @Test
    fun `one box reads singular and more boxes read plural in the message and total`() {
        val one = assaiMessage(assaiLines(mapOf("Nhoque 1kg" to "15")))
        assertTrue(one.contains("Nhoque 1kg: 1 caixa"))
        assertTrue(one.contains("Total: 1 caixa"))
        assertFalse(one.contains("1 caixas"))

        val two = assaiMessage(assaiLines(mapOf("Nhoque 1kg" to "30")))
        assertTrue(two.contains("Nhoque 1kg: 2 caixas"))
        assertTrue(two.contains("Total: 2 caixas"))
    }

    @Test
    fun `Spanish message singularizes one box and pluralizes more boxes and total`() {
        val one = assaiMessage(assaiLines(mapOf("Nhoque 1kg" to "15")), language = "es")
        assertTrue(one.contains("Nhoque 1kg: 1 caja"))
        assertTrue(one.contains("Total: 1 caja"))
        assertFalse(one.contains("1 cajas"))

        val two = assaiMessage(assaiLines(mapOf("Nhoque 1kg" to "30")), language = "es")
        assertTrue(two.contains("Nhoque 1kg: 2 cajas"))
        assertTrue(two.contains("Total: 2 cajas"))
    }

    @Test
    fun `the warning waits for the field to be left and leaves when it is re-entered`() {
        val lines = assaiLines(mapOf("Disco 200g" to "20"))
        assertTrue(assaiHasError(lines))

        assertEquals(emptyList<String>(), assaiVisibleErrors(lines, blurred = emptySet(), focused = null))
        assertEquals(emptyList<String>(), assaiVisibleErrors(lines, blurred = setOf("Disco 200g"), focused = "Disco 200g"))
        assertEquals(listOf("Disco 200g"), assaiVisibleErrors(lines, blurred = setOf("Disco 200g"), focused = null))
    }
}
