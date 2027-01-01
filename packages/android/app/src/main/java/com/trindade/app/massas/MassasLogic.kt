package com.trindade.app.massas

import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.MassaProductTotal
import com.trindade.app.network.MassasLaunchDayView

data class MassaCatalogItem(
    val code: String,
    val name: String,
    val unitsPerBox: Int,
)

/**
 * The 10 standard massa products according to the Trindade catalog.
 */
val STANDARD_MASSAS: List<MassaCatalogItem> = listOf(
    MassaCatalogItem("1045", "MASSA CASEIRA", 10),
    MassaCatalogItem("39", "MASSA DISCO 200G", 10),
    MassaCatalogItem("60", "MASSA DISCO 400G", 20),
    MassaCatalogItem("84", "MASSA DISCO 500G", 20),
    MassaCatalogItem("91", "MASSA LASANHA 500G", 20),
    MassaCatalogItem("1192", "MASSA QUADRADA", 15),
    MassaCatalogItem("5000", "MASSA ROLO 1KG", 10),
    MassaCatalogItem("1047", "MASSA ROLO 2KG", 6),
    MassaCatalogItem("22", "MASSA ROLO 500G", 15),
    MassaCatalogItem("1616", "MASSA TOKO", 10),
)

/** The three numbers the launch grid keeps separate: already launched, this shipment and the day total. */
data class MassasLaunchTotals(
    val launchedBoxes: Int,
    val launchedUnits: Int,
    val shipmentBoxes: Int,
    val shipmentUnits: Int,
) {
    val dayBoxes: Int get() = launchedBoxes + shipmentBoxes
    val dayUnits: Int get() = launchedUnits + shipmentUnits
}

/**
 * Sums the day the backend already returned and the boxes being typed now.
 *
 * No business rule lives here: `dayView.totalBoxes`/`totalUnits` are the server's own day totals and each
 * product carries its own; the shipment is just the current inputs converted with the catalog's units per box.
 */
fun massasLaunchTotals(
    dayView: MassasLaunchDayView?,
    quantities: Map<String, String>,
    catalog: List<MassaCatalogItem> = STANDARD_MASSAS,
): MassasLaunchTotals {
    val shipmentBoxes = catalog.sumOf { product ->
        (quantities[product.code]?.toIntOrNull() ?: 0).coerceAtLeast(0)
    }
    val shipmentUnits = catalog.sumOf { product ->
        (quantities[product.code]?.toIntOrNull() ?: 0).coerceAtLeast(0) * product.unitsPerBox
    }
    return MassasLaunchTotals(
        launchedBoxes = dayView?.totalBoxes ?: 0,
        launchedUnits = dayView?.totalUnits ?: 0,
        shipmentBoxes = shipmentBoxes,
        shipmentUnits = shipmentUnits,
    )
}

/**
 * Passive live-polling interval (15 seconds) for real-time collective sync across floor devices.
 */
const val POLL_INTERVAL_MS = 15000L

/**
 * Formats ISO YYYY-MM-DD into Brazilian DD/MM/YYYY.
 */
fun brazilianDate(date: String): String {
    val parts = date.split("-")
    return if (parts.size == 3 && parts[0].length == 4) {
        "${parts[2]}/${parts[1]}/${parts[0]}"
    } else {
        date
    }
}

/**
 * Formats WhatsApp message for massas launches with the collective summary of the day
 * plus a per-worker breakdown, with the redundant "MASSA" prefix removed from names.
 */
fun formatMassasWhatsAppMessage(
    view: MassasLaunchDayView,
    rows: List<MassasUnifiedRow>? = null,
    abbreviations: WhatsappAbbreviations = WhatsappAbbreviations.EMPTY,
): String {
    val lines = mutableListOf<String>()
    lines.add("🍝 *Lançamento de Massas — ${brazilianDate(view.date)}*")
    lines.add("")

    // With the unified rows the message covers the whole day: the launches recorded here and the seats the
    // plant recorded on its tablet, already deduplicated by `massasUnifiedRows`. Without them it falls back to
    // the local launches, which is what the screen had before the mirror existed.
    if (rows != null && rows.isNotEmpty()) {
        val body = unifiedMessageLines(view, rows, abbreviations)
        if (body != null) {
            lines.addAll(body)
            return lines.joinToString("\n")
        }
    }

    val launchedProducts = view.products.filter { it.totalUnits > 0 }
    // Un día vacío no tiene mensaje: devolver el encabezado solo sería mandarle al grupo una línea sin datos. Quien
    // dibuja la prévia decide cómo se lee el vacío ("Sem lançamentos para compartilhar") y deshabilita la acción.
    if (launchedProducts.isEmpty()) return ""

    // The same shape the report writes: the people first, then the day's collective summary. The heading carries
    // no `Por Trabalhador` line because the 👤 already says it, and no asterisks because the group reads plain.
    val workers = buildWorkerTotals(view)
    workers.forEach { worker ->
        lines.add("👤 ${worker.name}:")
        for (product in worker.products) {
            lines.add(workerLine(abbreviations, product.code, product.name, product.totalUnits, product.totalBoxes))
        }
        lines.add("")
    }

    lines.add("Resumo Coletivo:")
    for (product in launchedProducts) {
        lines.add(collectiveLine(abbreviations, product.code, product.name, product.totalUnits, product.totalBoxes))
    }

    return lines.joinToString("\n")
}

/**
 * The body of the message when the unified rows are available: the whole day, insumos excluded by the day's own
 * catalogue and each worker's boxes rounded per product exactly like the table does.
 *
 * Returns null when the rows carry nothing to say, so the caller keeps its "nothing yet" answer.
 */
private fun unifiedMessageLines(
    view: MassasLaunchDayView,
    rows: List<MassasUnifiedRow>,
    abbreviations: WhatsappAbbreviations,
): List<String>? {
    // The catalogue is the ten massas: a supply the mirror returned is not part of this message, and the
    // description never gets a vote.
    val catalog = view.products.map { it.code }.toSet()
    val massas = rows.filter { it.productCode.isNotBlank() && (catalog.isEmpty() || it.productCode in catalog) }
    if (massas.isEmpty()) return null

    data class ProductAccumulator(var name: String, var units: Int, var unitsPerBox: Int)
    data class WorkerProduct(var name: String, var units: Int, var unitsPerBox: Int)
    data class WorkerAccumulator(
        val name: String,
        var erpOnly: Boolean,
        val units: LinkedHashMap<String, WorkerProduct>,
    )

    val products = linkedMapOf<String, ProductAccumulator>()
    val workers = linkedMapOf<String, WorkerAccumulator>()

    for (row in massas) {
        val product = products.getOrPut(row.productCode) {
            ProductAccumulator(row.productName, 0, row.unitsPerBox)
        }
        product.units += row.units
        if (product.unitsPerBox <= 0 && row.unitsPerBox > 0) product.unitsPerBox = row.unitsPerBox

        val worker = workers.getOrPut(row.operatorKey) {
            WorkerAccumulator(row.operatorName, true, linkedMapOf())
        }
        if (row.state != MassasRowState.ERP_ONLY) worker.erpOnly = false
        val line = worker.units.getOrPut(row.productCode) {
            WorkerProduct(row.productName, 0, row.unitsPerBox)
        }
        line.units += row.units
    }

    val catalogOrder = view.products.map { it.code }
    val byCatalog = compareBy<String> { code ->
        val index = catalogOrder.indexOf(code)
        if (index < 0) Int.MAX_VALUE else index
    }

    val lines = mutableListOf<String>()
    val people = workers.values.sortedWith(compareBy { it.name.lowercase() })
    for (worker in people) {
        // The mark says the worker has no account here: the plant recorded him and Trindade only mirrors it.
        lines.add("👤 ${worker.name}${if (worker.erpOnly) " (só ERP)" else ""}:")
        for (code in worker.units.keys.sortedWith(byCatalog)) {
            val line = worker.units.getValue(code)
            lines.add(
                workerLine(
                    abbreviations,
                    code,
                    line.name,
                    line.units,
                    boxesForUnits(line.units, line.unitsPerBox),
                )
            )
        }
        lines.add("")
    }

    lines.add("Resumo Coletivo:")
    for (code in products.keys.sortedWith(byCatalog)) {
        val product = products.getValue(code)
        lines.add(
            collectiveLine(
                abbreviations,
                code,
                product.name,
                product.units,
                boxesForUnits(product.units, product.unitsPerBox),
            )
        )
    }

    return lines
}

/**
 * One product under a worker: the short name the table approved, the exact units and the boxes.
 *
 * Masas keeps its boxes where the report does not: the group reads "600 un (30 cx)" and knows how much of the
 * load walks out, which is the question this module answers every day.
 */
private fun workerLine(
    abbreviations: WhatsappAbbreviations,
    code: String,
    name: String,
    units: Int,
    boxes: Int,
): String = "- ${abbreviations.shortName(code, name)}: $units un ($boxes cx)"

/** The day's summary line: the 📦 the plant reads, and no code in sight. */
private fun collectiveLine(
    abbreviations: WhatsappAbbreviations,
    code: String,
    name: String,
    units: Int,
    boxes: Int,
): String = "📦 ${abbreviations.shortName(code, name)}: $units un ($boxes cx)"

private val MASSAS_PREFIX_REGEX = Regex("^MASSA\\s+(?:DE\\s+)?", RegexOption.IGNORE_CASE)

/**
 * Removes the leading "MASSA" (or "MASSA DE") prefix from a product name,
 * so the message reads "CASEIRA" instead of "MASSA CASEIRA".
 */
fun stripMassasPrefix(name: String): String = name.trim().replace(MASSAS_PREFIX_REGEX, "").trim()

data class MassaWorkerProductLine(
    val code: String,
    val name: String,
    val totalBoxes: Int,
    val totalUnits: Int,
)

data class MassaWorkerTotals(
    /** Cuenta del autor; null cuando el lanzamiento quedó anonimizado (se agrupa por el nombre en instantánea). */
    val userId: Int?,
    val name: String,
    val products: List<MassaWorkerProductLine>,
)

private fun <T> sortByCatalogOrder(items: List<T>, catalog: List<MassaProductTotal>, code: (T) -> String, name: (T) -> String): List<T> {
    val order = catalog.mapIndexed { index, product -> product.code to index }.toMap()
    return items.sortedWith(
        compareBy(
            { order[code(it)] ?: Int.MAX_VALUE },
            { name(it).lowercase() },
        )
    )
}

/**
 * Consolidates launches per product, using the catalog only as the source of names,
 * units per box and display order. This makes the collective summary follow the
 * selected worker filter instead of the server-wide aggregate.
 */
fun groupProductsFromLaunches(
    launches: List<MassaIndividualLaunch>,
    catalog: List<MassaProductTotal>,
): List<MassaProductTotal> {
    val catalogByCode = catalog.associateBy { it.code }
    val totals = linkedMapOf<String, MassaProductTotal>()

    for (launch in launches) {
        val meta = catalogByCode[launch.productCode]
        val current = totals[launch.productCode]
        totals[launch.productCode] = MassaProductTotal(
            code = launch.productCode,
            name = meta?.name ?: launch.productName,
            unitsPerBox = meta?.unitsPerBox
                ?: if (launch.boxes > 0) Math.round(launch.units.toFloat() / launch.boxes) else 0,
            totalBoxes = (current?.totalBoxes ?: 0) + launch.boxes,
            totalUnits = (current?.totalUnits ?: 0) + launch.units,
        )
    }

    return sortByCatalogOrder(
        totals.values.filter { it.totalUnits > 0 },
        catalog,
        code = { it.code },
        name = { it.name },
    )
}

/**
 * Lists the distinct workers who launched a given product, sorted by name.
 */
fun productWorkerNames(
    launches: List<MassaIndividualLaunch>,
    productCode: String,
): List<String> {
    return launches
        .filter { it.productCode == productCode }
        .mapNotNull { launch ->
            launch.displayName.trim().takeIf { it.isNotEmpty() }
                ?: launch.username.trim().takeIf { it.isNotEmpty() }
        }
        .distinct()
        .sortedBy { it.lowercase() }
}

/**
 * Builds the per-worker breakdown of the day, with products in catalog order.
 */
fun buildWorkerTotals(view: MassasLaunchDayView): List<MassaWorkerTotals> {
    data class Accumulator(
        var name: String,
        val products: LinkedHashMap<String, MassaWorkerProductLine>,
    )

    // La llave es la cuenta cuando existe; tras una exclusión definitiva la autoría es la instantánea
    // del nombre, así que los anonimizados se agrupan por ese nombre y no colapsan en un solo «null».
    val byUser = linkedMapOf<Any, Accumulator>()

    for (launch in view.launches) {
        val name = launch.displayName.trim().takeIf { it.isNotEmpty() }
            ?: launch.username.trim().takeIf { it.isNotEmpty() }
            ?: launch.userId?.let { "Operador $it" }
            ?: "Operador"
        val key: Any = launch.userId ?: "snapshot:${name.lowercase()}"
        val accumulator = byUser.getOrPut(key) { Accumulator(name, linkedMapOf()) }
        if (name.isNotEmpty()) accumulator.name = name

        val current = accumulator.products[launch.productCode]
        accumulator.products[launch.productCode] = MassaWorkerProductLine(
            code = launch.productCode,
            name = launch.productName,
            totalBoxes = (current?.totalBoxes ?: 0) + launch.boxes,
            totalUnits = (current?.totalUnits ?: 0) + launch.units,
        )
    }

    return byUser.map { (key, accumulator) ->
        MassaWorkerTotals(
            userId = key as? Int,
            name = accumulator.name,
            products = sortByCatalogOrder(
                accumulator.products.values.filter { it.totalUnits > 0 },
                view.products,
                code = { it.code },
                name = { it.name },
            ),
        )
    }
        .filter { it.products.isNotEmpty() }
        .sortedBy { it.name.lowercase() }
}

/**
 * Guard predicate determining if silent background polling should run.
 * Suspends when screen is inactive/hidden, when operator is actively editing or submitting,
 * or when viewing a past date (read-only historical view).
 */
fun shouldPollMassas(
    isScreenActive: Boolean,
    isEditing: Boolean,
    isSubmitting: Boolean,
    isToday: Boolean = true,
): Boolean {
    if (!isToday) return false
    if (!isScreenActive) return false
    if (isEditing) return false
    if (isSubmitting) return false
    return true
}

/**
 * Guard predicate determining if the user has permission to edit or delete an individual launch.
 * Restricted to the author of the launch or users with the admin role, and only permitted
 * on the current day (past dates are strictly read-only).
 *
 * A reconciled launch is settled for everybody: the seat already exists in the ERP, so the rule outranks the
 * role and the authorship instead of adding to them.
 */
fun canEditOrDeleteLaunch(
    launchUserId: Int?,
    currentUserId: Int?,
    isToday: Boolean = true,
    isReconciled: Boolean = false,
): Boolean {
    if (!isToday) return false
    // Un lanzamiento anonimizado no es de nadie: su autor ya no tiene cuenta con la que comparar.
    if (launchUserId == null) return false
    if (currentUserId == null) return false
    // Un lanzamiento conciliado ya está en el ERP: editarlo o borrarlo acá rompería la conciliación del día.
    if (isReconciled) return false
    return launchUserId == currentUserId
}

data class MassaOperator(
    /** Cuenta del operador; null cuando sus lanzamientos quedaron anonimizados (la identidad es el nombre). */
    val id: Int?,
    val name: String,
)

/**
 * Extracts unique operators who registered launches, sorted alphabetically by name.
 */
fun extractOperators(launches: List<MassaIndividualLaunch>): List<MassaOperator> {
    return launches
        .map { launch ->
            val name = launch.displayName.trim().takeIf { it.isNotEmpty() }
                ?: launch.username.trim().takeIf { it.isNotEmpty() }
                ?: launch.userId?.let { "Operador $it" }
                ?: "Operador"
            MassaOperator(launch.userId, name)
        }
        // Dos anonimizados distintos comparten userId null: se distinguen por el nombre en instantánea.
        .distinctBy { it.id?.let { id -> "id:$id" } ?: "snapshot:${it.name.lowercase()}" }
        .sortedBy { it.name.lowercase() }
}

/**
 * Filters individual launches by operator ID, or returns all launches when operatorId is null.
 */
fun filterLaunchesByOperator(
    launches: List<MassaIndividualLaunch>,
    operatorId: Int?
): List<MassaIndividualLaunch> {
    if (operatorId == null) return launches
    return launches.filter { it.userId == operatorId }
}

/**
 * Calculates total boxes and units for a selected operator, or null when operatorId is null.
 */
fun calculateOperatorSubtotal(
    launches: List<MassaIndividualLaunch>,
    operatorId: Int?
): Pair<Int, Int>? {
    if (operatorId == null) return null
    val filtered = filterLaunchesByOperator(launches, operatorId)
    val boxes = filtered.sumOf { it.boxes }
    val units = filtered.sumOf { it.units }
    return Pair(boxes, units)
}

