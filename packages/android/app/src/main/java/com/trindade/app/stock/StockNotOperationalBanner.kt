package com.trindade.app.stock

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.trindade.app.R
import com.trindade.app.ui.theme.TrindadeElevation

/**
 * El aviso que abre las dos pantallas de Estoque: el módulo no está operativo en la empresa.
 *
 * Solo lo ve el administrador -- el trabajador ni siquiera tiene la puerta -- y aun así se dice en
 * pantalla, porque una contagem dibujada como las demás se lee como oficial. El aviso va arriba de
 * todo, antes que cualquier número: lo que se lee primero es lo que la pantalla es.
 */
@Composable
fun StockNotOperationalBanner(modifier: Modifier = Modifier) {
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.errorContainer,
        ),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
        elevation = CardDefaults.cardElevation(defaultElevation = TrindadeElevation.card),
        modifier = modifier.fillMaxWidth().testTag(STOCK_NOT_OPERATIONAL_BANNER_TAG),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                text = stringResource(R.string.stock_not_operational_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                text = stringResource(R.string.stock_not_operational_body),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
        }
    }
}

/** La insignia que abre las dos pantallas de Estoque, para que un test la nombre. */
const val STOCK_NOT_OPERATIONAL_BANNER_TAG = "stock-not-operational-banner"
