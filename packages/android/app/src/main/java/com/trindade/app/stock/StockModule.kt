package com.trindade.app.stock

/**
 * Estado del módulo de Estoque en Android.
 *
 * Mientras esté en desarrollo, todas las capas (UI, ViewModel y repositorio) bloquean cualquier
 * alta nueva o reset de producto, sin borrar filas ni `entries_log`: la lectura del día y del
 * histórico sigue disponible.
 */
object StockModule {
    const val OPERATIONAL = false
}
