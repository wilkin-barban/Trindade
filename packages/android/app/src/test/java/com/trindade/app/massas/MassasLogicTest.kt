package com.trindade.app.massas

import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.MassaProductTotal
import com.trindade.app.network.MassasLaunchDayView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MassasLogicTest {

    @Test
    fun brazilianDate_formatsCorrectly() {
        assertEquals("18/05/2025", brazilianDate("2025-05-18"))
        assertEquals("01/01/2026", brazilianDate("2026-01-01"))
        assertEquals("invalid-date", brazilianDate("invalid-date"))
    }

    @Test
    fun standardMassasCatalog_containsExpected10Products() {
        assertEquals(10, STANDARD_MASSAS.size)
        val toko = STANDARD_MASSAS.first { it.code == "1616" }
        assertEquals("MASSA TOKO", toko.name)
        assertEquals(10, toko.unitsPerBox)

        val rolo2kg = STANDARD_MASSAS.first { it.code == "1047" }
        assertEquals("MASSA ROLO 2KG", rolo2kg.name)
        assertEquals(6, rolo2kg.unitsPerBox)

        val disco400 = STANDARD_MASSAS.first { it.code == "60" }
        assertEquals("MASSA DISCO 400G", disco400.name)
        assertEquals(20, disco400.unitsPerBox)
    }

    @Test
    fun formatMassasWhatsAppMessage_whenEmpty_returnsNoMessageWithoutTotalGeral() {
        val emptyView = MassasLaunchDayView(
            date = "2025-05-18",
            products = emptyList(),
            launches = emptyList(),
            totalBoxes = 0,
            totalUnits = 0,
        )

        val message = formatMassasWhatsAppMessage(emptyView)
        // Un día vacío no produce mensaje: la pantalla dibuja su propia prévia vacía y deshabilita la acción, en
        // vez de mandarle al grupo un encabezado sin datos.
        assertEquals("", message)
        assertFalse(message.contains("Total Geral"))
    }

    @Test
    fun formatMassasWhatsAppMessage_withLaunches_formatsUnitsAndOperatorsWithoutTotalGeral() {
        val view = MassasLaunchDayView(
            date = "2025-05-18",
            products = listOf(
                MassaProductTotal("1045", "MASSA CASEIRA", 10, totalBoxes = 5, totalUnits = 50),
                MassaProductTotal("1616", "MASSA TOKO", 10, totalBoxes = 2, totalUnits = 20),
                MassaProductTotal("39", "MASSA DISCO 200G", 10, totalBoxes = 0, totalUnits = 0),
            ),
            launches = listOf(
                MassaIndividualLaunch(
                    id = 1,
                    launchDate = "2025-05-18",
                    productCode = "1045",
                    productName = "MASSA CASEIRA",
                    boxes = 5,
                    units = 50,
                    userId = 2,
                    username = "joao",
                    displayName = "João Silva",
                    createdAt = "2025-05-18T10:00:00Z",
                    updatedAt = "2025-05-18T10:00:00Z",
                ),
                MassaIndividualLaunch(
                    id = 2,
                    launchDate = "2025-05-18",
                    productCode = "1616",
                    productName = "MASSA TOKO",
                    boxes = 2,
                    units = 20,
                    userId = 3,
                    username = "maria",
                    displayName = "Maria Souza",
                    createdAt = "2025-05-18T11:00:00Z",
                    updatedAt = "2025-05-18T11:00:00Z",
                ),
                MassaIndividualLaunch(
                    id = 3,
                    launchDate = "2025-05-18",
                    productCode = "1616",
                    productName = "MASSA TOKO",
                    boxes = 1,
                    units = 10,
                    userId = 2,
                    username = "joao",
                    displayName = "João Silva",
                    createdAt = "2025-05-18T12:00:00Z",
                    updatedAt = "2025-05-18T12:00:00Z",
                ),
            ),
            totalBoxes = 8,
            totalUnits = 80,
        )

        val message = formatMassasWhatsAppMessage(view)
        // El orden y la forma son los del Relatório: los operarios primero, cada uno con su encabezado 👤 y
        // sus líneas de guion corto, y el resumen colectivo al final con 📦.
        val expected = listOf(
            "🍝 *Lançamento de Massas — 18/05/2025*",
            "",
            "👤 João Silva:",
            "- CASEIRA: 50 un (5 cx)",
            "- TOKO: 10 un (1 cx)",
            "",
            "👤 Maria Souza:",
            "- TOKO: 20 un (2 cx)",
            "",
            "Resumo Coletivo:",
            "📦 CASEIRA: 50 un (5 cx)",
            "📦 TOKO: 20 un (2 cx)",
        ).joinToString("\n")

        assertEquals(expected, message)
        assertFalse(message.contains("MASSA "))
        assertFalse(message.contains("*Lançado por:*"))
        assertFalse(message.contains("Total Geral"))
    }

    @Test
    fun stripMassasPrefix_removesOnlyTheLeadingMassaPrefix() {
        assertEquals("CASEIRA", stripMassasPrefix("MASSA CASEIRA"))
        assertEquals("DISCO 200G", stripMassasPrefix("massa disco 200g".uppercase()))
        assertEquals("disco 200g", stripMassasPrefix("massa disco 200g"))
        assertEquals("ROLÔ DE QUEIJO", stripMassasPrefix("MASSA DE ROLÔ DE QUEIJO"))
        assertEquals("TOKO", stripMassasPrefix("  MASSA TOKO  "))
    }

    @Test
    fun groupProductsFromLaunches_followsTheFilteredLaunchesAndCatalogOrder() {
        val catalog = listOf(
            MassaProductTotal("1045", "MASSA CASEIRA", 10, totalBoxes = 8, totalUnits = 80),
            MassaProductTotal("1616", "MASSA TOKO", 10, totalBoxes = 3, totalUnits = 30),
            MassaProductTotal("39", "MASSA DISCO 200G", 10, totalBoxes = 0, totalUnits = 0),
        )
        val launches = listOf(
            MassaIndividualLaunch(
                id = 1, productCode = "1045", productName = "MASSA CASEIRA",
                boxes = 5, units = 50, userId = 2, username = "joao", displayName = "João Silva",
            ),
            MassaIndividualLaunch(
                id = 2, productCode = "1045", productName = "MASSA CASEIRA",
                boxes = 3, units = 30, userId = 3, username = "maria", displayName = "Maria Souza",
            ),
            MassaIndividualLaunch(
                id = 3, productCode = "1616", productName = "MASSA TOKO",
                boxes = 3, units = 30, userId = 2, username = "joao", displayName = "João Silva",
            ),
        )

        val all = groupProductsFromLaunches(launches, catalog)
        assertEquals(listOf("1045", "1616"), all.map { it.code })
        assertEquals(listOf(8, 3), all.map { it.totalBoxes })
        assertEquals(listOf(80, 30), all.map { it.totalUnits })
        assertEquals(listOf("João Silva", "Maria Souza"), productWorkerNames(launches, "1045"))

        val onlyMaria = filterLaunchesByOperator(launches, 3)
        val mariaProducts = groupProductsFromLaunches(onlyMaria, catalog)
        assertEquals(1, mariaProducts.size)
        assertEquals("1045", mariaProducts[0].code)
        assertEquals(3, mariaProducts[0].totalBoxes)
        assertEquals(30, mariaProducts[0].totalUnits)
        assertEquals(listOf("Maria Souza"), productWorkerNames(onlyMaria, "1045"))
        assertTrue(productWorkerNames(onlyMaria, "1616").isEmpty())
    }

    @Test
    fun productWorkerNames_ordersNamesByCodeUnitLikeTheWebBuild() {
        val launches = listOf(
            MassaIndividualLaunch(
                id = 1, productCode = "1045", productName = "MASSA CASEIRA",
                boxes = 1, units = 10, userId = 1, username = "alvaro", displayName = "Álvaro Nunes",
            ),
            MassaIndividualLaunch(
                id = 2, productCode = "1045", productName = "MASSA CASEIRA",
                boxes = 1, units = 10, userId = 2, username = "bruno", displayName = "Bruno Lima",
            ),
            MassaIndividualLaunch(
                id = 3, productCode = "1045", productName = "MASSA CASEIRA",
                boxes = 1, units = 10, userId = 3, username = "ana", displayName = "Ana Souza",
            ),
        )

        assertEquals(
            listOf("Ana Souza", "Bruno Lima", "Álvaro Nunes"),
            productWorkerNames(launches, "1045"),
        )
        assertEquals(
            listOf("Ana Souza", "Bruno Lima", "Álvaro Nunes"),
            extractOperators(launches).map { it.name },
        )
    }

    @Test
    fun shouldPollMassas_respectsGuards() {
        assertTrue(shouldPollMassas(isScreenActive = true, isEditing = false, isSubmitting = false))
        assertFalse(shouldPollMassas(isScreenActive = false, isEditing = false, isSubmitting = false))
        assertFalse(shouldPollMassas(isScreenActive = true, isEditing = true, isSubmitting = false))
        assertFalse(shouldPollMassas(isScreenActive = true, isEditing = false, isSubmitting = true))
        assertFalse(shouldPollMassas(isScreenActive = true, isEditing = true, isSubmitting = true))
        // Suspends polling on past dates (historical view)
        assertFalse(shouldPollMassas(isScreenActive = true, isEditing = false, isSubmitting = false, isToday = false))
    }

    @Test
    fun canEditOrDeleteLaunch_onlyAllowsTheAuthor() {
        // The author can edit their own launch, which is the contract the server enforces.
        assertTrue(canEditOrDeleteLaunch(launchUserId = 5, currentUserId = 5))
        // Nobody else can, administrators included: the backend compares user_id, not a role.
        assertFalse(canEditOrDeleteLaunch(launchUserId = 10, currentUserId = 5))
        // Unauthenticated cannot edit
        assertFalse(canEditOrDeleteLaunch(launchUserId = 10, currentUserId = null))
        // Past dates strictly forbid edits even for the author
        assertFalse(canEditOrDeleteLaunch(launchUserId = 5, currentUserId = 5, isToday = false))
    }

    @Test
    fun canEditOrDeleteLaunch_refusesALaunchTheErpAlreadyHas() {
        // Conciliado gana sobre el rol y sobre la autoría: el asiento ya está en Delphi, y moverlo o borrarlo
        // acá dejaría el día de la planta y el libro de la empresa diciendo cosas distintas.
        assertFalse(
            canEditOrDeleteLaunch(launchUserId = 5, currentUserId = 5, isReconciled = true),
        )
        // Y sigue permitido mientras no esté conciliado, aunque sea de otro día... no: el día manda igual.
        assertTrue(canEditOrDeleteLaunch(launchUserId = 5, currentUserId = 5, isReconciled = false))
    }

    @Test
    fun anonymizedLaunches_areNotEditableAndGroupBySnapshotName() {
        val anonGabriel = MassaIndividualLaunch(
            id = 11, productCode = "1045", productName = "MASSA CASEIRA",
            boxes = 2, units = 20, userId = null, username = "Gabriel Teste", displayName = "Gabriel Teste",
        )
        val anonMaria = MassaIndividualLaunch(
            id = 12, productCode = "1045", productName = "MASSA CASEIRA",
            boxes = 1, units = 10, userId = null, username = "Maria Teste", displayName = "Maria Teste",
        )
        val own = MassaIndividualLaunch(
            id = 13, productCode = "1045", productName = "MASSA CASEIRA",
            boxes = 3, units = 30, userId = 5, username = "ana", displayName = "Ana",
        )
        // Un anonimizado no es «del usuario actual» para ninguna comparación de propiedad.
        assertFalse(canEditOrDeleteLaunch(launchUserId = null, currentUserId = 5))
        assertFalse(canEditOrDeleteLaunch(launchUserId = anonGabriel.userId, currentUserId = 5))
        // Dos anonimizados distintos no colapsan en un solo operador «null»: se agrupan por la instantánea.
        val view = MassasLaunchDayView(date = "2026-12-30", launches = listOf(anonGabriel, anonMaria, own))
        val totals = buildWorkerTotals(view)
        assertEquals(listOf("Ana", "Gabriel Teste", "Maria Teste"), totals.map { it.name })
        assertEquals(listOf(5, null, null), totals.map { it.userId })
        assertEquals(listOf("Ana", "Gabriel Teste", "Maria Teste"), extractOperators(listOf(anonGabriel, anonMaria, own)).map { it.name })
    }

    @Test
    fun operatorFilteringAndSubtotal_behavesExpectedly() {
        val launches = listOf(
            MassaIndividualLaunch(
                id = 1,
                launchDate = "2026-10-21",
                productCode = "1045",
                productName = "MASSA CASEIRA",
                boxes = 4,
                units = 40,
                userId = 10,
                username = "carlos",
                displayName = "Carlos Bento",
                createdAt = "2026-10-21T09:00:00Z",
                updatedAt = "2026-10-21T09:00:00Z",
            ),
            MassaIndividualLaunch(
                id = 2,
                launchDate = "2026-10-21",
                productCode = "1047",
                productName = "MASSA ROLO 2KG",
                boxes = 3,
                units = 18,
                userId = 20,
                username = "ana",
                displayName = "Ana Silva",
                createdAt = "2026-10-21T10:00:00Z",
                updatedAt = "2026-10-21T10:00:00Z",
            ),
            MassaIndividualLaunch(
                id = 3,
                launchDate = "2026-10-21",
                productCode = "39",
                productName = "MASSA DISCO 200G",
                boxes = 2,
                units = 20,
                userId = 10,
                username = "carlos",
                displayName = "Carlos Bento",
                createdAt = "2026-10-21T11:00:00Z",
                updatedAt = "2026-10-21T11:00:00Z",
            ),
        )

        // extractOperators
        val operators = extractOperators(launches)
        assertEquals(2, operators.size)
        assertEquals(20, operators[0].id)
        assertEquals("Ana Silva", operators[0].name)
        assertEquals(10, operators[1].id)
        assertEquals("Carlos Bento", operators[1].name)

        // filterLaunchesByOperator
        assertEquals(3, filterLaunchesByOperator(launches, null).size)
        val carlosLaunches = filterLaunchesByOperator(launches, 10)
        assertEquals(2, carlosLaunches.size)
        assertTrue(carlosLaunches.all { it.userId == 10 })

        val anaLaunches = filterLaunchesByOperator(launches, 20)
        assertEquals(1, anaLaunches.size)
        assertEquals(2, anaLaunches[0].id)

        // calculateOperatorSubtotal
        assertEquals(null, calculateOperatorSubtotal(launches, null))
        val carlosSubtotal = calculateOperatorSubtotal(launches, 10)
        assertEquals(Pair(6, 60), carlosSubtotal)

        val anaSubtotal = calculateOperatorSubtotal(launches, 20)
        assertEquals(Pair(3, 18), anaSubtotal)
    }

    @Test
    fun launchCalculation_multipliesUnitsPerBoxCorrectly() {
        val standard = STANDARD_MASSAS.find { it.code == "1045" } // 10 units/box
        val boxes = 5
        val units = boxes * (standard?.unitsPerBox ?: 10)
        assertEquals(50, units)

        val rolo2kg = STANDARD_MASSAS.find { it.code == "1047" } // 6 units/box
        val roloBoxes = 4
        val roloUnits = roloBoxes * (rolo2kg?.unitsPerBox ?: 6)
        assertEquals(24, roloUnits)
    }
}

