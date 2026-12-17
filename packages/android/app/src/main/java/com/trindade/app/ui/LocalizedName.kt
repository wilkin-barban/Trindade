package com.trindade.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import java.util.Locale

/**
 * El idioma en el que la app está dibujando, leído de la composición.
 *
 * Es el mismo que resuelve los `stringResource`, así que un mes o un nombre de catálogo
 * formateado con él nunca queda en el otro idioma de la pantalla que lo rodea (D4).
 */
@Composable
fun rememberAppLocale(): Locale =
    LocalConfiguration.current.locales.get(0) ?: Locale.forLanguageTag("pt-BR")

/** Si la app se está dibujando en español. */
@Composable
fun isSpanishAppLocale(): Boolean = rememberAppLocale().language.startsWith("es")

/**
 * El nombre de catálogo en el idioma de la app, con el otro como respaldo.
 *
 * Las tareas y categorías guardan nombre pt y es; mostrar siempre el pt dejaba la lista
 * Admin en portugués dentro de la UI en español.
 */
fun localizedCatalogName(namePt: String, nameEs: String, isSpanish: Boolean): String =
    if (isSpanish && nameEs.isNotBlank()) nameEs else namePt.ifBlank { nameEs }
