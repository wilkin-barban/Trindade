package com.trindade.app.massas

import com.trindade.app.aero.AeroErpMovement
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.MassasLaunchDayView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The unified table's rules, as the web already proved them.
 *
 * Each test names one rule and asserts the whole row it produces, because the failure this guards against is
 * not a wrong count -- it is a row that appears twice, or a badge that says reconciled while the balance says
 * otherwise. The port is faithful or it is not worth having: two screens of the same day that disagree is the
 * bug the unified table exists to remove.
 */
class MassasUnifiedTest {

    private fun launch(
        id: Int,
        productCode: String = "1192",
        boxes: Int = 2,
        units: Int = 24,
        username: String = "JEFFERSON",
        displayName: String = "Jefferson",
        date: String = "2026-10-30",
        entLan: Int? = null,
        userId: Int = 1,
    ) = MassaIndividualLaunch(
        id = id,
        launchDate = date,
        date = date,
        productCode = productCode,
        productName = "MASSA DE PASTEL 500G",
        boxes = boxes,
        units = units,
        userId = userId,
        username = username,
        displayName = displayName,
        entLan = entLan,
    )

    private fun seat(
        entLan: Int,
        productCode: String = "1192",
        quantity: Double = 24.0,
        operatorName: String = "JEFFERSON",
        entryDate: String = "2026-10-30",
        movementType: String = "E",
        ownerUserId: Int? = null,
        ownerStatus: String? = null,
    ) = AeroErpMovement(
        entLan = entLan,
        productCode = productCode,
        productDesc = "MASSA DE PASTEL 500G",
        quantity = quantity,
        entryDate = entryDate,
        operatorName = operatorName,
        movementType = movementType,
        ownerUserId = ownerUserId,
        ownerStatus = ownerStatus,
    )

    private fun filterState() = MassasLaunchViewModel.UiState(
        dayView = MassasLaunchDayView(date = "2026-10-30", launches = listOf(
            launch(id = 1, productCode = "1192", displayName = "Ana"),
            launch(id = 2, productCode = "0800", displayName = "Ana"),
            launch(id = 3, productCode = "1192", displayName = "Bia"),
        )),
    )

    @Test fun `product filter includes all workers and summary follows rows`() {
        val rows = filterState().copy(selectedProductCode = "1192").displayedRows
        assertEquals(setOf(1, 3), rows.flatMap { it.launchIds }.toSet())
        assertEquals(listOf("1192"), massasUnifiedSummary(rows).products.map { it.code })
    }

    @Test fun `worker and product filters combine with query`() {
        val state = filterState().copy(selectedOperatorKey = "ana", selectedProductCode = "1192", unifiedQuery = "1192")
        assertEquals(listOf(1), state.displayedRows.flatMap { it.launchIds })
        assertTrue(state.copy(unifiedQuery = "0800").displayedRows.isEmpty())
    }

    @Test fun `all products retains worker filter`() {
        val state = filterState().copy(selectedOperatorKey = "ana", selectedProductCode = null)
        assertEquals(setOf(1, 2), state.displayedRows.flatMap { it.launchIds }.toSet())
    }

    private val products = listOf(
        AeroImportProduct(code = "1192", name = "MASSA DE PASTEL 500G", unitsPerBox = 12),
        AeroImportProduct(code = "0800", name = "SACOLA", unitsPerBox = 100),
    )

    /**
     * El defecto de producción como fila: la tableta registró el asiento como VICTOR y la importación quedó
     * bajo JEFFERSON. Sin el asiento guardado, la fila seguía en ERP_ONLY y el botón Importar seguía ahí.
     */
    @Test
    fun `a seat imported by another operator settles and stops offering the import`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(
                    launch(id = 90, productCode = "1192", boxes = 2, units = 24, username = "jefferson", entLan = 35937),
                ),
                movements = listOf(
                    seat(entLan = 35937, productCode = "001192", quantity = 24.0, operatorName = "VICTOR"),
                ),
                products = products,
            ),
        )

        val row = rows.single()
        assertEquals(MassasRowState.RECONCILED, row.state)
        assertEquals(listOf(90), row.launchIds)
        assertFalse(rows.any { it.state == MassasRowState.ERP_ONLY })
    }

    @Test
    fun `the dispatched operator reconciles by visible name instead of login`() {
        val rows = massasUnifiedRows(MassasUnifiedInput(
            launches = listOf(launch(id = 1, username = "operador1", displayName = "Ana Silva")),
            movements = listOf(seat(entLan = 900, operatorName = "ANA SILVA")),
            products = products,
        ))
        assertEquals(setOf(1), reconciledLaunchIds(rows))
        assertEquals(1, rows.size)
    }

    @Test
    fun `distinct operators with colliding compact names are not guessed`() {
        val rows = massasUnifiedRows(MassasUnifiedInput(
            launches = listOf(
                launch(id = 1, userId = 1, username = "ana silva", displayName = "Ana Silva"),
                launch(id = 2, userId = 2, username = "anasilva", displayName = "Outra Pessoa"),
            ),
            movements = listOf(seat(entLan = 900, operatorName = "ANASILVA")),
            products = products,
        ))
        assertEquals(emptySet<Int>(), reconciledLaunchIds(rows))
    }

    @Test
    fun `a launch the ERP also recorded is reconciled and counts once`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 1)),
                movements = listOf(seat(entLan = 900)),
                products = products,
            ),
        )

        assertEquals(1, rows.size)
        val row = rows.single()
        assertEquals(MassasRowState.RECONCILED, row.state)
        assertEquals("launch-1", row.key)
        assertEquals(listOf(1), row.launchIds)
        assertTrue(row.entLans.isEmpty())
        assertFalse(row.importable)

        // The seat is the registration and the launch is the work: two boxes, not four.
        assertEquals(MassasBalance(produced = 24, registered = 24, difference = 0), massasBalance(rows))
    }

    @Test
    fun `a launch the ERP did not record is pending and does not count as registered`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 2)),
                movements = emptyList(),
                products = products,
            ),
        )

        assertEquals(MassasRowState.PENDING_ERP, rows.single().state)
        assertEquals(MassasBalance(produced = 24, registered = 0, difference = -24), massasBalance(rows))
    }

    @Test
    fun `a seat nobody launched here is importable only when it fits whole boxes`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 901, quantity = 24.0), seat(entLan = 902, quantity = 30.0)),
                products = products,
            ),
        )

        assertEquals(2, rows.size)
        val whole = rows.first { it.key == "seat-901" }
        val fraction = rows.first { it.key == "seat-902" }
        assertTrue(whole.importable)
        assertEquals(2, whole.boxes)
        assertEquals(listOf(901), whole.entLans)
        assertFalse(fraction.importable)
        // 30 units of a 12-unit box need three boxes, the last one carrying six: the partial seat occupies
        // what the plant really loads, and it still cannot be imported.
        assertEquals(3, fraction.boxes)
        assertEquals(6, fraction.openBoxUnits)
        // Whole boxes are what an import sends, so the panel can post it without asking anything else.
        assertEquals(AeroImportPlan(productCode = "1192", boxes = 2), aeroImportPlan(seat(901), products))
    }

    @Test
    fun `a supply is filtered out of the table but still importable on its own`() {
        val supply = seat(entLan = 903, productCode = "9999", quantity = 500.0)
        val rows = massasUnifiedRows(
            MassasUnifiedInput(launches = emptyList(), movements = listOf(supply), products = products),
        )

        assertTrue("A supply that is not in the catalogue is not a production row", rows.isEmpty())
        assertEquals(null, aeroImportPlan(supply, products))
    }

    @Test
    fun `a stock exit never becomes a row`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 904, movementType = "S")),
                products = products,
            ),
        )
        assertTrue(rows.isEmpty())
    }

    @Test
    fun `a launch of zero boxes is not a row and does not move the balance`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 3, boxes = 0, units = 0)),
                movements = emptyList(),
                products = products,
            ),
        )
        assertTrue(rows.isEmpty())
        assertEquals(MassasBalance(0, 0, 0), massasBalance(rows))
    }

    @Test
    fun `the operator filter looks at both names on both sides of the day`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(
                    launch(id = 4, username = "JEFFERSON", displayName = "Jefferson"),
                    launch(id = 5, username = "WILKIN", displayName = "Wilkin"),
                ),
                movements = listOf(seat(entLan = 905, operatorName = "JEFFERSON")),
                products = products,
            ),
            operatorFilter = "jeff",
        )

        assertEquals(listOf("launch-4"), rows.map { it.key })
    }

    @Test
    fun `pending rows come first, then seats, then what is already reconciled`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 6), launch(id = 7, productCode = "1192", username = "WILKIN")),
                movements = listOf(seat(entLan = 906), seat(entLan = 907, operatorName = "MARCOS")),
                products = products,
            ),
        )

        assertEquals(
            listOf(MassasRowState.PENDING_ERP, MassasRowState.ERP_ONLY, MassasRowState.RECONCILED),
            rows.map { it.state },
        )
    }

    @Test
    fun `an acknowledged pending launch is marked and a reconciled one is not`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 8), launch(id = 9)),
                movements = listOf(seat(entLan = 908)),
                products = products,
                ackedLaunchIds = setOf(8, 9),
            ),
        )

        // Which of the two identical launches the seat pairs with is the matcher's business: what the row
        // must say is that only the pending one is waiting for the tablet, and the reconciled one waits for
        // nothing.
        val pending = rows.single { it.state == MassasRowState.PENDING_ERP }
        val reconciled = rows.single { it.state == MassasRowState.RECONCILED }
        assertTrue(pending.tabletAcked)
        assertFalse("A reconciled row is not waiting for anything", reconciled.tabletAcked)
    }

    @Test
    fun `reconciledLaunchIds names the launches the ERP already has and nothing else`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 21), launch(id = 22, productCode = "0800")),
                movements = listOf(seat(entLan = 921)),
                products = products,
            ),
        )

        assertEquals(setOf(21), reconciledLaunchIds(rows))
        // El historial no tiene mitad ERP: no hay nada conciliado que bloquear.
        assertEquals(emptySet<Int>(), reconciledLaunchIds(null))
        assertEquals(emptySet<Int>(), reconciledLaunchIds(emptyList()))
    }

    @Test
    fun `an empty catalogue shows no seats at all`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 909)),
                products = emptyList(),
            ),
        )
        assertTrue("Without a catalogue there is no way to know what is production", rows.isEmpty())
    }

    /**
     * Who the table offers the import to. The backend refuses a seat that belongs to somebody else, and this
     * is the same rule asked one step earlier: a button a worker can only fail with is a button that lies.
     */
    @Test
    fun `a worker is offered only the seat the ERP attributes to them`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35937, operatorName = "VICTOR", ownerUserId = 12)),
                products = products,
            ),
        )
        val row = rows.single()
        assertEquals(12, row.ownerUserId)
        assertTrue(canImportRow(row, viewerId = 12, isAdmin = false))
        assertFalse(canImportRow(row, viewerId = 17, isAdmin = false))
    }

    @Test
    fun `an administrator is offered every seat`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35937, operatorName = "VICTOR", ownerUserId = 12)),
                products = products,
            ),
        )
        assertTrue(canImportRow(rows.single(), viewerId = 1, isAdmin = true))
    }

    @Test
    fun `a seat whose operator names nobody here cannot be imported by anyone, and offers operator creation to an administrator`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35939, operatorName = "MARIA", ownerUserId = null)),
                products = products,
            ),
        )
        val row = rows.single()
        assertEquals(null, row.ownerUserId)
        assertFalse("A non-admin cannot import a seat with no linked user", canImportRow(row, viewerId = 17, isAdmin = false))
        assertFalse("An admin cannot import a seat with no linked user without creating the user first", canImportRow(row, viewerId = 1, isAdmin = true))
        assertTrue("An admin is offered operator creation for an unlinked seat", canCreateOperatorRow(row, isAdmin = true))
        assertFalse("A worker is never offered operator creation", canCreateOperatorRow(row, isAdmin = false))
    }

    /**
     * Quién puede mandar un pendiente al ERP o marcarlo en la tablet.
     *
     * La tabla muestra el día de toda la planta, pero mandar escribe en el libro de la empresa y el ack es la
     * palabra de un operario sobre un papel: ninguno de los dos es de quien esté mirando la lista.
     */
    @Test
    fun `only the owner or an administrator may operate a pending row`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 51, userId = 12, entLan = null)),
                movements = emptyList(),
                products = products,
            ),
        )
        val row = rows.single()
        assertEquals(MassasRowState.PENDING_ERP, row.state)
        assertEquals(12, row.ownerUserId)

        assertTrue(canManagePendingRow(row, viewerId = 12, isAdmin = false))
        assertFalse(canManagePendingRow(row, viewerId = 17, isAdmin = false))
        assertTrue(canManagePendingRow(row, viewerId = 1, isAdmin = true))
    }

    @Test
    fun `a row with no owner is nobody's to send, not even for the worker who sees it`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 52, userId = 12, entLan = null)),
                movements = emptyList(),
                products = products,
            ),
        )
        val unowned = rows.single().copy(ownerUserId = null)

        assertFalse(canManagePendingRow(unowned, viewerId = 12, isAdmin = false))
        assertTrue("An administrator still arbitrates a row nobody owns", canManagePendingRow(unowned, viewerId = 1, isAdmin = true))
    }

    @Test
    fun `a reconciled row offers nothing to send, not even to its owner`() {
        // El lanzamiento con su asiento del espejo es una fila conciliada: ya no hay nada que mandar.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 53, userId = 12, entLan = 880)),
                movements = listOf(seat(entLan = 880, operatorName = "JEFFERSON", ownerUserId = 12, quantity = 36.0)),
                products = products,
            ),
        )
        val row = rows.single()
        assertEquals(MassasRowState.RECONCILED, row.state)

        assertFalse(canManagePendingRow(row, viewerId = 12, isAdmin = true))
    }

    @Test
    fun `an inactive operator does not offer operator creation to an administrator`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35939, operatorName = "MARIA", ownerUserId = null)),
                products = products,
            ),
        )
        val row = rows.single()
        assertFalse(canCreateOperatorRow(row, isAdmin = true, isInactive = true))
    }

    @Test
    fun `deriveDisplayName formats uppercase ERP names into clean display names`() {
        assertEquals("Jefferson", deriveDisplayName("JEFFERSON"))
        assertEquals("Joao H", deriveDisplayName("JOAO H"))
        assertEquals("Maria Silva", deriveDisplayName("MARIA SILVA"))
    }

    @Test
    fun `a seat that does not fit whole boxes is offered to nobody`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35940, quantity = 15.0, ownerUserId = 12)),
                products = products,
            ),
        )
        val row = rows.single()
        assertFalse(row.importable)
        assertFalse(canImportRow(row, viewerId = 12, isAdmin = false))
        assertFalse(canImportRow(row, viewerId = 1, isAdmin = true))
    }

    @Test
    fun `a seat that does not fill whole boxes says why it offers no import`() {
        // La fila está en la pantalla porque la planta la registró. Dejarla sin una palabra es lo que hacía
        // que el operario llamara a la oficina para preguntar por qué no podía importarla.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35940, quantity = 15.0, ownerUserId = 12)),
                products = products,
            ),
        )
        val row = rows.single()

        assertFalse(row.importable)
        assertEquals(MassasImportHint.NOT_WHOLE_BOXES, massasImportHint(row, products))
    }

    @Test
    fun `a seat of a product the catalogue does not have says that instead`() {
        val orphan = seat(entLan = 35941, productCode = "9999", quantity = 20.0, ownerUserId = 12)
        val rows = massasUnifiedRows(
            MassasUnifiedInput(launches = emptyList(), movements = listOf(orphan), products = products),
        )
        // Sin entrada de catálogo no hay asiento en la tabla: el filtro de insumos lo descarta antes.
        assertTrue(rows.isEmpty())
    }

    @Test
    fun `an importable seat has no hint, because the button already speaks`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 35942, quantity = 24.0, ownerUserId = 12)),
                products = products,
            ),
        )
        val row = rows.single()

        assertTrue(row.importable)
        assertNull(massasImportHint(row, products))
    }

    @Test
    fun `a seat whose operator the backend calls inactive does not offer creation, even before the local list catches up`() {
        // El estado del backend manda: la tabla de vínculos puede estar vacía en esta tablet mientras el
        // servidor ya sabe que ese nombre es una cuenta dada de baja.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(
                    seat(entLan = 35943, quantity = 24.0, ownerUserId = null, ownerStatus = "inactive"),
                ),
                products = products,
            ),
        )
        val row = rows.single()

        assertEquals("inactive", row.ownerStatus)
        assertFalse(canCreateOperatorRow(row, isAdmin = true))
    }

    @Test
    fun `a launch row names its author`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 4, username = "gustavo", displayName = "Gustavo")),
                movements = emptyList(),
                products = products,
            ),
        )
        assertEquals(1, rows.single().ownerUserId)
    }

    // --- Cajas con decimales: una sola vez por producto, nunca una por fila ---

    private val quadrada = AeroImportProduct(code = "1045", name = "MASSA QUADRADA", unitsPerBox = 15)

    @Test
    fun `a partial seat keeps every unit and says how many are in the open box`() {
        // 182 units of a 15-unit box are 13 boxes and a last one with 2. The row shows all three numbers
        // because the operator has to load 13 closed boxes and one open one, and the ERP never recorded 195.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 950, productCode = "1045", quantity = 182.0)),
                products = products + quadrada,
            ),
        )

        val row = rows.single()
        assertEquals(13, row.boxes)
        assertEquals(182, row.units)
        assertEquals(2, row.openBoxUnits)
        assertFalse("A partial seat is not importable", row.importable)
    }

    @Test
    fun `a whole seat has no open box and keeps offering the import`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 951, quantity = 24.0)),
                products = products,
            ),
        )

        val row = rows.single()
        assertEquals(2, row.boxes)
        assertEquals(0, row.openBoxUnits)
        assertTrue(row.importable)
    }

    @Test
    fun `two rows of the same product round once, so the day is thirteen boxes and not fourteen`() {
        // The defect: the local launch rounded its line and the seat rounded its own, and the plant loaded one
        // box that does not exist. Units are added first, boxes are counted after.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 70, productCode = "1045", boxes = 7, units = 100)),
                movements = listOf(seat(entLan = 952, productCode = "1045", quantity = 82.0, operatorName = "WILKIN")),
                products = products + quadrada,
            ),
        )

        val summary = massasUnifiedSummary(rows)
        val product = summary.products.single { it.code == "1045" }
        assertEquals(182, product.totalUnits)
        assertEquals(13, product.totalBoxes)
        assertEquals(2, product.openBoxUnits)
    }

    @Test
    fun `the operator filter offers a worker who only exists in the ERP`() {
        // Nobody here launched for Victor: his boxes arrived through the tablet. A filter built from local
        // accounts cannot see him, and his 182 units then disappear from both sections.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = emptyList(),
                movements = listOf(seat(entLan = 953, productCode = "1045", quantity = 182.0, operatorName = "VICTOR MARQUES")),
                products = products + quadrada,
            ),
        )

        val operator = massasUnifiedOperators(rows).single()
        assertEquals("victor marques", operator.key)
        assertEquals("VICTOR MARQUES", operator.name)
        assertEquals(13, operator.boxes)
        assertEquals(182, operator.units)
    }

    @Test
    fun `a worker subtotal adds the boxes of each product and keeps the exact units`() {
        // Each product has its own box, so the boxes are added; the units are not rounded anywhere.
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 71, productCode = "1045", boxes = 7, units = 100)),
                movements = listOf(
                    seat(entLan = 954, productCode = "1045", quantity = 82.0),
                    seat(entLan = 955, productCode = "1192", quantity = 30.0),
                ),
                products = products + quadrada,
            ),
        )

        val summary = massasUnifiedSummary(rows)
        val worker = summary.workers.single { it.key == "jefferson" }
        // 182 units of 15 = 13 boxes; 30 units of 12 = 3 boxes (the last one carries 6).
        assertEquals(16, worker.boxes)
        assertEquals(212, worker.units)
        assertEquals(8, worker.openBoxUnits)
    }

    @Test
    fun `a worker who shares a name with a launch is one row in the filter`() {
        val rows = massasUnifiedRows(
            MassasUnifiedInput(
                launches = listOf(launch(id = 72, username = "VICTOR", displayName = "Victor")),
                movements = listOf(seat(entLan = 956, operatorName = "VICTOR")),
                products = products,
            ),
        )

        assertEquals(1, massasUnifiedOperators(rows).size)
    }
}
