package com.trindade.app.salida

/** Una línea de la baja, como se escribe en la pantalla: código del catálogo y unidades enteras. */
data class SalidaLine(val code: String, val quantity: Int)

/** La baja armada: las líneas que salen y el total de unidades. */
data class SalidaSelection(val lines: List<SalidaLine>) {
    val totalUnits: Int = lines.sumOf { it.quantity }

    val isEmpty: Boolean = lines.isEmpty()
}

/**
 * El viaje Salida como intención (Fase 2).
 *
 * El cuerpo `saidasitem` lo construye el servidor desde los items locales y viaja verbatim en
 * `payloadBodies`; este cliente solo corta los `itemIds` en viajes que el claim acepta. Ya no hay
 * constructor local de payload ERP: una segunda autoridad sobre producto/cantidad/operador es
 * exactamente lo que la fase retira.
 */
object SalidaErpPayload {

    /** El claim acepta de 1 a 8 items por viaje; el siguiente renueva con previousAttemptId. */
    const val BATCH_MAX = 8

    /** Los viajes de a ocho itemIds, en el orden del movimiento. */
    fun trips(itemIds: List<Int>): List<List<Int>> = itemIds.chunked(BATCH_MAX)
}
