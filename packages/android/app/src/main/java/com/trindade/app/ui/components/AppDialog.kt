package com.trindade.app.ui.components

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.window.DialogProperties
import com.trindade.app.ui.theme.TrindadeElevation

/**
 * El único diálogo de mensajes de la app (D3).
 *
 * No hay Toast ni Snackbar en ningún módulo: el feedback es inline en la pantalla o este
 * diálogo. Antes cada pantalla llamaba `AlertDialog` directo y la forma/color/elevación eran
 * el default de la librería en 22 sitios; ahora el sistema es uno: radio `extraLarge` del
 * tema, superficie tonal `surfaceContainerHigh` y elevación [TrindadeElevation.dialog], la
 * misma que dibujan los dos `BasicAlertDialog` de contenido largo (Ayuda y picker de
 * Horários) y el formulario admin, que comparten estos tokens aunque su layout sea propio.
 *
 * Una pantalla nueva no llama `AlertDialog`: llama esto. El test de higiene D3 lo comprueba
 * escaneando las fuentes.
 */
@Composable
fun AppAlertDialog(
    onDismissRequest: () -> Unit,
    confirmButton: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    dismissButton: (@Composable () -> Unit)? = null,
    icon: (@Composable () -> Unit)? = null,
    title: (@Composable () -> Unit)? = null,
    text: (@Composable () -> Unit)? = null,
    shape: Shape = MaterialTheme.shapes.extraLarge,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainerHigh,
    iconContentColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    titleContentColor: Color = MaterialTheme.colorScheme.onSurface,
    textContentColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    properties: DialogProperties = DialogProperties(),
) {
    AlertDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = confirmButton,
        modifier = modifier,
        dismissButton = dismissButton,
        icon = icon,
        title = title,
        text = text,
        shape = shape,
        containerColor = containerColor,
        iconContentColor = iconContentColor,
        titleContentColor = titleContentColor,
        textContentColor = textContentColor,
        tonalElevation = TrindadeElevation.dialog,
        properties = properties,
    )
}
