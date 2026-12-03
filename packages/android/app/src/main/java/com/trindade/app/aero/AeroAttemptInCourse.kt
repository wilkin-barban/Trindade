package com.trindade.app.aero

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.coroutineContext

/**
 * El intento que un viaje al ERP tiene en curso, para la llamada que tiene que declararlo.
 *
 * El viaje abre su identificador -- el mismo del par `requested`/`result` de la auditoría -- y el reclamo del
 * despacho lo lleva al servidor en `X-Trindade-Attempt`: la línea que explica un reclamo que no concedió nada se
 * lee con el intento que la produjo. Sin eso, el campo llegaba nulo justo en el caso que se quería diagnosticar.
 *
 * Viaja en el contexto de la corrutina y no como parámetro de la puerta porque el reclamo entra por
 * [AeroDispatchClaimPort], una interfaz que el viaje no puede reescribir: el contexto es lo único que atraviesa esa
 * costura sin cambiarle la firma ni inventar un segundo identificador. La llamada que la declara -- el repositorio
 * de masas -- lo lee con [aeroAttemptInCourse] y la que no viene de un viaje no declara nada.
 */
class AeroAttemptInCourse(val attemptId: String) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<AeroAttemptInCourse>
}

/** El intento de la corrutina que llama, o null cuando la llamada no nace de un viaje al ERP. */
suspend fun aeroAttemptInCourse(): String? = coroutineContext[AeroAttemptInCourse]?.attemptId
