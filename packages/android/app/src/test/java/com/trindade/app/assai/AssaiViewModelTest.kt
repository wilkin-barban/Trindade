package com.trindade.app.assai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the order screen holds, tested without a screen and without a device.
 *
 * The ViewModel owns the moment -- which field was left, which one is being typed in -- and asks the pure
 * rule about the numbers. These cases pin the same behaviour the web pins: silence while a field is being
 * edited, a warning once it is left, and a total that only counts what can be served.
 */
class AssaiViewModelTest {

    @Test
    fun `typing does not accuse and leaving the field does`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onFocus("Nhoque 1kg")
        vm.onQuantityChange("Nhoque 1kg", "20")

        assertTrue("el pedido ya es inexacto", vm.hasError())
        assertEquals(emptyList<String>(), vm.visibleErrors())

        vm.onBlur("Nhoque 1kg")
        assertEquals(listOf("Nhoque 1kg"), vm.visibleErrors())
    }

    @Test
    fun `coming back into a field clears its warning`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onQuantityChange("Disco 200g", "20")
        vm.onBlur("Disco 200g")
        assertEquals(listOf("Disco 200g"), vm.visibleErrors())

        vm.onFocus("Disco 200g")
        assertEquals(emptyList<String>(), vm.visibleErrors())
        vm.onQuantityChange("Disco 200g", "160")
        assertEquals(emptyList<String>(), vm.visibleErrors())
        assertFalse(vm.hasError())
    }

    @Test
    fun `the total counts only the products that can be served`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onQuantityChange("Nhoque 1kg", "30")
        vm.onQuantityChange("Rolo 2kg", "20")
        vm.onQuantityChange("Disco 200g", "20")
        assertEquals(4, vm.totalBoxes())
    }

    @Test
    fun `an empty order says so instead of travelling empty`() {
        assertTrue(AssaiViewModel(TestAbbreviations()).message().contains("Nenhum produto"))
    }

    @Test
    fun `selecting a day updates the message header and toggling it clears it`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onQuantityChange("Nhoque 1kg", "30")
        assertTrue(vm.message().startsWith("🛒 Pedido Assaí\n"))

        vm.onDaySelect("Sexta-feira")
        assertEquals("Sexta-feira", vm.state.value.selectedDay)
        assertTrue(vm.message().startsWith("🛒 Pedido Assaí Sexta-feira\n"))

        // Toggling the same day clears it
        vm.onDaySelect("Sexta-feira")
        assertNull(vm.state.value.selectedDay)
        assertTrue(vm.message().startsWith("🛒 Pedido Assaí\n"))
    }

    @Test
    fun `the chat link needs a number that can carry one`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onQuantityChange("Nhoque 1kg", "30")
        assertNull("sin número no hay conversación", vm.whatsappLink())

        vm.onNumberChange("   ")
        assertNull("un número en blanco no abre conversación", vm.whatsappLink())

        vm.onNumberChange("123")
        assertNull("un número incompleto no abre conversación", vm.whatsappLink())

        vm.onNumberChange("(11) 99999-8888")
        val link = vm.whatsappLink()
        assertTrue(link != null && link.startsWith("https://api.whatsapp.com/send?phone=5511999998888"))
    }

    @Test
    fun `less than one box is an error and shows feedback after leaving the field`() {
        val vm = AssaiViewModel(TestAbbreviations())
        vm.onQuantityChange("Nhoque 1kg", "10")
        vm.onBlur("Nhoque 1kg")
        assertTrue(vm.hasError())
        assertEquals(listOf("Nhoque 1kg"), vm.visibleErrors())

        val zero = AssaiViewModel(TestAbbreviations())
        zero.onQuantityChange("Nhoque 1kg", "0")
        zero.onBlur("Nhoque 1kg")
        assertTrue("cero no es una caja", zero.hasError())
        assertEquals(listOf("Nhoque 1kg"), zero.visibleErrors())
    }

    @Test
    fun `Spanish message singularizes one box and pluralizes two`() {
        val one = AssaiViewModel(TestAbbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "15")
        }
        assertTrue(one.message("es").contains("Nhoque 1kg: 1 caja"))
        assertTrue(one.message("es").contains("Total: 1 caja"))

        val two = AssaiViewModel(TestAbbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "30")
        }
        assertTrue(two.message("es").contains("Nhoque 1kg: 2 cajas"))
        assertTrue(two.message("es").contains("Total: 2 cajas"))
    }

    @Test
    fun `the order message singularizes one box and pluralizes the total`() {
        val one = AssaiViewModel(TestAbbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "15")
        }
        assertTrue(one.message().contains("Nhoque 1kg: 1 caixa"))
        assertTrue(one.message().contains("Total: 1 caixa"))
        assertFalse(one.message().contains("1 caixas"))

        val two = AssaiViewModel(TestAbbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "30")
        }
        assertTrue(two.message().contains("Nhoque 1kg: 2 caixas"))
        assertTrue(two.message().contains("Total: 2 caixas"))
    }
}

/**
 * La tabla del WhatsApp, sin Android de por medio.
 *
 * La fuente real lee un asset del APK; acá se construye desde el mismo JSON que viaja en el proyecto, así el
 * mensaje de Assaí se prueba con las abreviaturas que la planta va a leer.
 */
private class TestAbbreviations : com.trindade.app.massas.WhatsappAbbreviationsSource(null) {
    override val table: com.trindade.app.massas.WhatsappAbbreviations
        get() = com.trindade.app.massas.WhatsappAbbreviations.parse(
            """{"catalogueByCode":{},"catalogueByName":{},"erpByName":{}}""",
        )
}
