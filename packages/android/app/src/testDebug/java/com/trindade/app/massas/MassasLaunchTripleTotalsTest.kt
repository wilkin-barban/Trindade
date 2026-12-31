package com.trindade.app.massas

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import com.trindade.app.network.MassaProductTotal
import com.trindade.app.network.MassasLaunchDayView
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The editable Masas grid has to say what the day already holds, separately from the boxes being typed.
 *
 * The operator saw only the empty input and "0 un": a day with 10 boxes / 88 units already launched looked
 * exactly like an empty day and invited duplicating what was already recorded.
 */
@RunWith(RobolectricTestRunner::class)
class MassasLaunchTripleTotalsTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `a product row separates already launched, this shipment and the day total`() {
        composeRule.setContent {
            TrindadeTheme {
                MassasLaunchProductRow(
                    product = MassaCatalogItem("1045", "MASSA CASEIRA", 10),
                    alreadyBoxes = 10,
                    alreadyUnits = 88,
                    boxesStr = "2",
                    onQuantityChange = {},
                )
            }
        }

        composeRule.onNodeWithTag("massas-already-1045")
            .assertTextContains("Já lançado hoje: 10 cx / 88 un")
        composeRule.onNodeWithTag("massas-day-total-1045")
            .assertTextContains("Total do dia: 12 cx / 108 un")
        composeRule.onNodeWithText("Este envio").assertIsDisplayed()
    }

    @Test
    fun `the helper adds this shipment to the day the backend returned`() {
        val view = MassasLaunchDayView(
            date = "2026-12-30",
            products = listOf(
                MassaProductTotal(
                    code = "1045",
                    name = "MASSA CASEIRA",
                    unitsPerBox = 10,
                    totalBoxes = 10,
                    totalUnits = 88,
                ),
            ),
            launches = emptyList(),
            totalBoxes = 10,
            totalUnits = 88,
        )

        val totals = massasLaunchTotals(view, mapOf("1045" to "2"))

        assertEquals(10, totals.launchedBoxes)
        assertEquals(88, totals.launchedUnits)
        assertEquals(2, totals.shipmentBoxes)
        assertEquals(20, totals.shipmentUnits)
        assertEquals(12, totals.dayBoxes)
        assertEquals(108, totals.dayUnits)

        val empty = massasLaunchTotals(null, emptyMap())
        assertEquals(0, empty.launchedBoxes)
        assertEquals(0, empty.launchedUnits)
        assertEquals(0, empty.shipmentBoxes)
        assertEquals(0, empty.shipmentUnits)
        assertEquals(0, empty.dayBoxes)
        assertEquals(0, empty.dayUnits)
    }

    @Test
    fun `an empty day shows zero in both totals and the bar`() {
        composeRule.setContent {
            TrindadeTheme {
                MassasLaunchProductRow(
                    product = MassaCatalogItem("1045", "MASSA CASEIRA", 10),
                    alreadyBoxes = 0,
                    alreadyUnits = 0,
                    boxesStr = "",
                    onQuantityChange = {},
                )
            }
        }

        composeRule.onNodeWithTag("massas-already-1045")
            .assertTextContains("Já lançado hoje: 0 cx / 0 un")
        composeRule.onNodeWithTag("massas-day-total-1045")
            .assertTextContains("Total do dia: 0 cx / 0 un")
    }

    @Test
    fun `the launch bar shows the three totals separated`() {
        composeRule.setContent {
            TrindadeTheme {
                MassasLaunchBar(
                    hasAnyQuantity = true,
                    isSubmitting = false,
                    onClear = {},
                    onLaunch = {},
                    launchedBoxes = 10,
                    launchedUnits = 88,
                    shipmentBoxes = 2,
                    shipmentUnits = 20,
                )
            }
        }

        composeRule.onNodeWithTag("massas-launch-already")
            .assertTextContains("10 cx / 88 un")
        composeRule.onNodeWithTag("massas-launch-shipment")
            .assertTextContains("2 cx / 20 un")
        composeRule.onNodeWithTag("massas-launch-day-total")
            .assertTextContains("12 cx / 108 un")
    }
}
