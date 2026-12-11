package com.trindade.app.salida

import com.trindade.app.contract.models.SalidaErpOnlyResponse
import com.trindade.app.contract.models.SalidaErpOnlyResponseSeatsInner

internal fun salidaErpOnlySeats(date: String, response: SalidaErpOnlyResponse?): List<SalidaErpOnlyResponseSeatsInner> =
    response?.takeIf { it.date == date }?.seats.orEmpty()
