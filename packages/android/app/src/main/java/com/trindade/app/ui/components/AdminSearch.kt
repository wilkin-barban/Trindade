package com.trindade.app.ui.components

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.trindade.app.R
import java.text.Normalizer

/**
 * El buscador de las listas Admin (D4): tareas, choferes y demás catálogos son listas
 * largas de tarjetas y encontrar una era recorrerla entera con el dedo.
 *
 * Filtra en el cliente sobre lo ya cargado -- el catálogo completo ya está en pantalla,
 * así que pedirle otra vuelta al servidor por cada tecla sería más lento y no más cierto.
 */
@Composable
fun AdminSearchField(
    query: String,
    onQueryChange: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        label = { Text(stringResource(R.string.admin_search_label)) },
        singleLine = true,
        modifier = modifier.fillMaxWidth().testTag("admin-search"),
    )
}

/**
 * Si [query] encuentra alguno de [fields], sin acentos ni mayúsculas.
 *
 * "camara" tiene que encontrar "Câmara" y "higiene" a "Higiene": en planta se escribe
 * sin acentos y el catálogo los lleva. Una consulta vacía encuentra todo.
 */
fun matchesSearchQuery(query: String, vararg fields: String?): Boolean {
    val needle = foldForSearch(query.trim())
    if (needle.isEmpty()) return true
    return fields.any { field -> field != null && foldForSearch(field).contains(needle) }
}

/** Minúsculas sin diacríticos: la forma en la que dos textos se comparan buscando. */
internal fun foldForSearch(text: String): String =
    Normalizer.normalize(text.lowercase(), Normalizer.Form.NFD)
        .replace(Regex("\\p{Mn}+"), "")
