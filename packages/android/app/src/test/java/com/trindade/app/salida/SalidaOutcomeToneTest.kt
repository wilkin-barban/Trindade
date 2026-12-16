package com.trindade.app.salida

import com.trindade.app.R
import com.trindade.app.ui.UiText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * El tono de la ventana dice qué pasó con la planta y con el archivo.
 *
 * Sin host configurado el resultado es `NotConfigured`, y antes no era `Failed`: la ventana mostraba el texto
 * correcto con ✅ y "Tudo certo". Sólo `Complete` es éxito; lo demás dejó la baja pendiente. Y un envío completo cuyo
 * veredicto Trindade no guardó tampoco es éxito: la ventana diría que se registró algo que el archivo no tiene.
 */
class SalidaOutcomeToneTest {
    @Test
    fun `only a complete trip is a success`() {
        assertTrue(salidaErpOutcomeSucceeded(SalidaErpOutcome.Complete(documents = 1)))
    }

    @Test
    fun `partial, failed, not configured and skipped are not`() {
        assertFalse(salidaErpOutcomeSucceeded(SalidaErpOutcome.Partial(sent = 1, failed = 1, message = null)))
        assertFalse(salidaErpOutcomeSucceeded(SalidaErpOutcome.Failed(message = "offline")))
        assertFalse(salidaErpOutcomeSucceeded(SalidaErpOutcome.NotConfigured))
        assertFalse(salidaErpOutcomeSucceeded(SalidaErpOutcome.Skipped))
    }

    @Test
    fun `a trip whose verdict the server refused by date is not a success and says so`() {
        val refused = SalidaErpOutcome.Complete(
            documents = 1,
            verdictRefusal = SalidaErpVerdictRefusal.OUTSIDE_TODAY,
        )

        assertFalse("el veredicto no quedó registrado", salidaErpOutcomeSucceeded(refused))
        // La frase del servidor pone la acción: mirar la fecha del movimiento y no reenviarlo.
        assertEquals(
            UiText.of(R.string.salida_erp_result_outside_today),
            salidaErpNotice(refused).localizedMessage,
        )
        assertTrue(salidaErpNotice(refused).isError)
    }

    @Test
    fun `a trip whose verdict was recorded keeps the ordinary sentence`() {
        val notice = salidaErpNotice(SalidaErpOutcome.Complete(documents = 2))

        assertFalse(notice.isError)
        assertEquals(UiText.of(R.string.salida_erp_complete, 2), notice.localizedMessage)
    }
}
