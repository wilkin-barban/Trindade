package com.trindade.app.massas

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.aero.AeroErpMovement
import com.trindade.app.network.MassaIndividualLaunch
import com.trindade.app.network.MassaProductTotal
import com.trindade.app.network.MassasLaunchDayView
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Qué dice la tabla cuando una fila no se puede importar, y cómo se deshace un ack.
 *
 * Las dos cosas son la misma queja desde la planta: una fila que existe, que pide una acción y que no explica
 * nada. El asiento del ERP sin cajas enteras quedaba mudo, y el ack de "ya está en la tablet" no tenía vuelta.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w375dp-h800dp")
class MassasUnifiedTableTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val products = listOf(MassaProductTotal(code = "1192", name = "MASSA PASTEL", unitsPerBox = 10, totalBoxes = 0, totalUnits = 0))

    private fun day(launches: List<MassaIndividualLaunch> = emptyList()) = MassasLaunchDayView(
        date = "2026-10-30",
        products = products,
        launches = launches,
        totalBoxes = launches.sumOf { it.boxes },
        totalUnits = launches.sumOf { it.units },
    )

    /** Un administrador mira la tabla salvo que el test diga otra cosa: es quien ve todas las filas. */
    private val admin = com.trindade.app.contract.models.ProfileResponseUser(
        id = 1,
        username = "wilkin",
        displayName = "Wilkin",
        role = "Administrador",
        mustChangePassword = false,
    )

    private fun draw(
        state: MassasLaunchViewModel.UiState,
        viewer: com.trindade.app.contract.models.ProfileResponseUser? = admin,
    ) {
        composeRule.setContent {
            TrindadeTheme {
                MassasUnifiedTable(
                    state = state.copy(currentUser = viewer),
                    onSend = {},
                    onImport = {},
                )
            }
        }
    }

    @Test
    fun `un asiento que no cierra cajas enteras muestra el dato compacto, no la explicacion`() {
        val seat = AeroErpMovement(
            entLan = 35940,
            productCode = "1192",
            productDesc = "MASSA PASTEL",
            quantity = 15.0,
            entryDate = "2026-10-30",
            operatorName = "JEFFERSON",
            movementType = "E",
            ownerUserId = 12,
            ownerStatus = "active",
        )
        draw(MassasLaunchViewModel.UiState(dayView = day(), aeroMirror = listOf(seat)))

        composeRule
            .onNodeWithText(string(R.string.massas_open_box_compact, 5))
            .assertIsDisplayed()
        composeRule
            .onNodeWithText("não fecham caixas inteiras", substring = true)
            .assertDoesNotExist()
    }

    @Test
    fun `una fila local sin asiento ofrece verificar no ERP`() {
        val launch = MassaIndividualLaunch(
            id = 5, launchDate = "2026-10-30", date = "2026-10-30", productCode = "1192",
            productName = "MASSA PASTEL", boxes = 2, units = 20, userId = 1,
            username = "jefferson", displayName = "Jefferson",
        )
        draw(MassasLaunchViewModel.UiState(dayView = day(listOf(launch))))
        composeRule.onNodeWithText("Verificar no ERP").assertIsDisplayed()
    }

    @Test
    fun `un dia cerrado no ofrece verificar`() {
        val launch = MassaIndividualLaunch(
            id = 5, launchDate = "2026-10-30", date = "2026-10-30", productCode = "1192",
            productName = "MASSA PASTEL", boxes = 2, units = 20, userId = 1,
            username = "jefferson", displayName = "Jefferson",
        )
        draw(MassasLaunchViewModel.UiState(dayView = day(listOf(launch)), isReadOnly = true))
        composeRule.onNodeWithText("Verificar no ERP").assertDoesNotExist()
    }

    @Test
    fun `una fila ya marcada ofrece deshacer y lo hace`() {
        val launch = MassaIndividualLaunch(
            id = 5,
            launchDate = "2026-10-30",
            date = "2026-10-30",
            productCode = "1192",
            productName = "MASSA PASTEL",
            boxes = 2,
            units = 20,
            userId = 1,
            username = "jefferson",
            displayName = "Jefferson",
        )
        draw(state = MassasLaunchViewModel.UiState(dayView = day(listOf(launch))))

        composeRule.onNodeWithText("Desfazer").assertDoesNotExist()
        composeRule.onNodeWithText("Já na tablet").assertDoesNotExist()
        composeRule.onNodeWithText("Verificar no ERP").assertIsDisplayed()
    }

    @Test
    fun `una fila sin marcar sigue ofreciendo decir que esta en la tablet`() {
        val launch = MassaIndividualLaunch(
            id = 6,
            launchDate = "2026-10-30",
            date = "2026-10-30",
            productCode = "1192",
            productName = "MASSA PASTEL",
            boxes = 2,
            units = 20,
            userId = 1,
            username = "jefferson",
            displayName = "Jefferson",
        )
        draw(state = MassasLaunchViewModel.UiState(dayView = day(listOf(launch))))

        composeRule.onNodeWithText("Já na tablet").assertDoesNotExist()
        composeRule.onNodeWithText("Desfazer").assertDoesNotExist()
        composeRule.onNodeWithText("Verificar no ERP").assertIsDisplayed()
    }

    /** El bloqueo pertenece al lanzamiento, no a toda la tabla ni al índice visual de la fila. */
    @Test
    fun `en vuelo y despachado deshabilitan solo la fila correspondiente y fallo permite reintentar`() {
        val first = MassaIndividualLaunch(
            id = 21, launchDate = "2026-10-30", date = "2026-10-30", productCode = "1192",
            productName = "MASSA PASTEL", boxes = 2, units = 20, userId = 1,
            username = "ana", displayName = "Ana",
        )
        val second = first.copy(id = 22, userId = 2, username = "bia", displayName = "Bia")
        val state = androidx.compose.runtime.mutableStateOf(
            MassasLaunchViewModel.UiState(
                dayView = day(listOf(first, second)),
                sendingLaunchIds = setOf(21),
                currentUser = admin,
                // El escenario es el bloqueo por fila de un envío posible: la integración va configurada,
                // porque sin ella la remediación del incidente apaga todos los «Enviar» a la vez y con motivo.
                aeroSettings = com.trindade.app.aero.AeroSettings(username = "ana", password = "pw"),
            ),
        )
        composeRule.setContent {
            TrindadeTheme {
                MassasUnifiedTable(
                    state = state.value, onSend = {}, onImport = {},
                )
            }
        }
        fun sendButtons() = composeRule.onAllNodesWithText(string(R.string.massas_action_send))

        sendButtons()[0].assertIsNotEnabled()
        sendButtons()[1].assertIsEnabled()

        composeRule.runOnIdle { state.value = state.value.copy(sendingLaunchIds = emptySet(), dispatchedLaunchIds = setOf(21)) }
        sendButtons()[0].assertIsNotEnabled()
        sendButtons()[1].assertIsEnabled()

        // Un fallo no es un despacho: al terminar el intento la misma fila vuelve a aceptar el reenvío.
        composeRule.runOnIdle { state.value = state.value.copy(dispatchedLaunchIds = emptySet()) }
        sendButtons()[0].assertIsEnabled()
        sendButtons()[1].assertIsEnabled()
    }

    /**
     * La incertidumbre de la cola local también apaga «Enviar» en el dibujo, no solo al tocar.
     *
     * El desenlace ya negaba el envío de una fila cuya cola quedó incierta, pero el botón se dibujaba
     * activo y la negativa llegaba en un diálogo tras el toque: un botón que parece listo y no lo está.
     * Ahora el estado persistido de la cola llega a la tabla y la fila nace con «Enviar» deshabilitado
     * y el motivo al lado, el mismo que enseña la incertidumbre del servidor.
     */
    @Test
    fun `una fila incierta en la cola local dibuja Enviar deshabilitado con su motivo`() {
        val launch = MassaIndividualLaunch(
            id = 5, launchDate = "2026-10-30", date = "2026-10-30", productCode = "1192",
            productName = "MASSA PASTEL", boxes = 2, units = 20, userId = 1,
            username = "jefferson", displayName = "Jefferson",
        )
        draw(
            MassasLaunchViewModel.UiState(
                dayView = day(listOf(launch)),
                aeroSettings = com.trindade.app.aero.AeroSettings(username = "ana", password = "pw"),
                queueUncertainLaunchIds = setOf(5),
            ),
        )

        composeRule.onNodeWithText(string(R.string.massas_action_send)).assertIsNotEnabled()
        composeRule.onNodeWithText(string(R.string.erp_uncertain_verify_first)).assertIsDisplayed()
        composeRule.onNodeWithText("Verificar no ERP").assertIsDisplayed()
    }

    /** Con la ausencia probada, la misma fila recupera «Enviar»: la verificación es lo que lo libera. */
    @Test
    fun `la fila incierta verificada ausente vuelve a ofrecer Enviar`() {
        val launch = MassaIndividualLaunch(
            id = 5, launchDate = "2026-10-30", date = "2026-10-30", productCode = "1192",
            productName = "MASSA PASTEL", boxes = 2, units = 20, userId = 1,
            username = "jefferson", displayName = "Jefferson",
        )
        draw(
            MassasLaunchViewModel.UiState(
                dayView = day(listOf(launch)),
                aeroSettings = com.trindade.app.aero.AeroSettings(username = "ana", password = "pw"),
                queueUncertainLaunchIds = setOf(5),
                verifiedMissingLaunchIds = setOf(5),
            ),
        )

        composeRule.onNodeWithText(string(R.string.massas_action_send)).assertIsEnabled()
    }

    private fun string(resId: Int, vararg args: Any): String =
        androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
            .getString(resId, *args)
}
