package com.trindade.app.auth

/** Al login, el teléfono toma la credencial ERP propia del vault servidor. */
fun interface AeroCredentialSyncer {
    suspend fun sync()
}
