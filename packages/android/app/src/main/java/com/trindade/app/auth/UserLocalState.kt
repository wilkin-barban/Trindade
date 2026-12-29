package com.trindade.app.auth

/**
 * Estado local por usuario (Fase 3).
 *
 * Colas, outbox, acks y auditoría pendiente se guardan bajo una clave con namespace del id de
 * usuario de la sesión: otro usuario en el mismo dispositivo no los lee, no los drena y no los
 * hereda. Sin sesión (o sesión legacy sin id) no se lee ni se escribe nada de nadie: fail-closed.
 *
 * Las claves legacy sin namespace no se pueden atribuir a un usuario, así que no se heredan: el
 * primer acceso las descarta. Es deliberado: atribuirlas a quien abra la app tras actualizar
 * podría entregar la cola o la credencial ERP de otra persona.
 */
object UserLocalState {
    fun key(userId: Int?, key: String): String? =
        userId?.takeIf { it > 0 }?.let { "u$it:$key" }

    fun prefix(userId: Int?): String? = userId?.takeIf { it > 0 }?.let { "u$it:" }
}

/** Limpieza al cerrar sesión: credencial ERP y estado de sesión fuera; lo namespaced queda solo para su dueño. */
fun interface SessionLocalStateCleaner {
    fun clearForLogout()
}
