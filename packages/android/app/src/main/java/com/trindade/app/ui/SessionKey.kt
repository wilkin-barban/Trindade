package com.trindade.app.ui

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * Clave de la sesión en curso para los ViewModel de pantalla.
 *
 * Sin esto, un ViewModel guardado por la Activity sobrevive al logout y el siguiente usuario hereda
 * borradores, cantidades y estado del anterior. Con la generación de sesión como clave, cada sesión
 * estrena ViewModels; el estado persistido ya va namespaced por usuario en los almacenes.
 */
val LocalSessionKey = staticCompositionLocalOf { "no-session" }
