package com.trindade.app.aero

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

const val ERP_SLOW_NOTICE_SECONDS = 15

fun shouldShowErpSlowNotice(elapsedSeconds: Int): Boolean =
    elapsedSeconds >= ERP_SLOW_NOTICE_SECONDS

/** El contador pertenece a la corrutina que lo recoge y se detiene al cancelarla. */
fun erpProgressSeconds(): Flow<Int> = flow {
    var seconds = 0
    while (true) {
        emit(seconds++)
        delay(1_000)
    }
}
