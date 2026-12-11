package com.trindade.app.salida

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * El bloque de salidas del ERP en el histórico.
 *
 * Sólo se dibuja en el día de hoy -- el pasado se queda con el share, que es la regla del módulo -- y ya no ofrece
 * sincronizar: lo que hay que reenviar sale con el «Enviar ao ERP» de cada fila. Queda la fecha del día y la misma
 * tarjeta del Relatório.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [33], qualifiers = "w390dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SalidaErpBlockTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun copy(id: Int, vararg args: Any): String = context.getString(id, *args)

    @Test
    fun `the block shows the day and the report card, with no sync control`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaErpBlock(day = null, date = "19/11/2026")
            }
        }

        composeRule.onNodeWithTag(SALIDA_HISTORY_ERP_DATE_TAG).assertIsDisplayed()
        composeRule.onNodeWithText("19/11/2026").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-history-erp-block").assertIsDisplayed()
        // El botón y su etiqueta de última lectura ya no existen en este histórico.
        composeRule.onNodeWithText(copy(R.string.massas_sync_erp)).assertDoesNotExist()
    }
}
