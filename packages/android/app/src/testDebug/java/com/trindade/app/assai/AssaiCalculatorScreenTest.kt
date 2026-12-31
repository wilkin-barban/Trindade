package com.trindade.app.assai

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.massas.WhatsappAbbreviations
import com.trindade.app.massas.WhatsappAbbreviationsSource
import com.trindade.app.ui.theme.TrindadeTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AssaiCalculatorScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun copy(id: Int): String = context.getString(id)

    private fun abbreviations(): WhatsappAbbreviationsSource = object : WhatsappAbbreviationsSource(null) {
        override val table: WhatsappAbbreviations
            get() = WhatsappAbbreviations.parse("""{"catalogueByCode":{},"catalogueByName":{},"erpByName":{}}""")
    }

    private fun preparedViewModel(): AssaiViewModel {
        val abbreviations = abbreviations()
        return AssaiViewModel(abbreviations).apply {
            onQuantityChange("Nhoque 1kg", "30")
            onNumberChange("11999998888")
        }
    }

    @Test
    fun `tapping whatsapp share never displays opening conversation text below button`() {
        val vm = preparedViewModel()
        composeRule.setContent {
            TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(copy(R.string.whatsapp_send_button)).performScrollTo().performClick()

        composeRule.onAllNodesWithText(copy(R.string.stock_whatsapp_opening)).assertCountEquals(0)
        composeRule.onNode(isDialog()).assertDoesNotExist()
    }

    @Test
    fun `missing phone disables whatsapp and shows actionable feedback without opening an intent`() {
        val vm = AssaiViewModel(abbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "30")
        }
        composeRule.setContent {
            TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(copy(R.string.whatsapp_send_button)).assertIsNotEnabled()
        composeRule.onNodeWithText(copy(R.string.stock_whatsapp_invalid_phone)).assertIsDisplayed()
        composeRule.onNode(isDialog()).assertDoesNotExist()
    }

    @Test
    fun `invalid phone disables whatsapp and shows actionable feedback`() {
        val vm = AssaiViewModel(abbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "30")
            onNumberChange("123")
        }
        composeRule.setContent {
            TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
        }

        composeRule.onNodeWithText(copy(R.string.whatsapp_send_button)).assertIsNotEnabled()
        composeRule.onNodeWithText(copy(R.string.stock_whatsapp_invalid_phone)).assertIsDisplayed()
        composeRule.onNode(isDialog()).assertDoesNotExist()
    }

    @Test
    fun `one box is shown singular in Portuguese and the validation message is explicit`() {
        val vm = AssaiViewModel(abbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "15")
            onQuantityChange("Disco 200g", "20")
            onBlur("Disco 200g")
        }
        composeRule.setContent {
            TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
        }

        composeRule.onAllNodesWithText("1 caixas", substring = true).assertCountEquals(0)
        assertTrue(
            "la línea y el total deben mostrar 1 caixa",
            composeRule.onAllNodesWithText("1 caixa", substring = true).fetchSemanticsNodes().size >= 2,
        )
        composeRule.onNodeWithText("mínimo 1 caixa", substring = true).assertExists()
    }

    @Test
    @Config(qualifiers = "es-w400dp-h1000dp")
    fun `one box is shown singular in Spanish`() {
        val vm = AssaiViewModel(abbreviations()).apply {
            onQuantityChange("Nhoque 1kg", "15")
        }
        composeRule.setContent {
            TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
        }

        composeRule.onAllNodesWithText("1 cajas", substring = true).assertCountEquals(0)
        assertTrue(
            "la línea y el total deben mostrar 1 caja",
            composeRule.onAllNodesWithText("1 caja", substring = true).fetchSemanticsNodes().size >= 2,
        )
    }

    @Test
    fun `failing startActivity shows error ActionResultDialog without inline note`() {
        val vm = preparedViewModel()
        val failingContext = object : ContextWrapper(context) {
            override fun startActivity(intent: Intent?) {
                throw ActivityNotFoundException("no handler")
            }
        }
        composeRule.setContent {
            CompositionLocalProvider(LocalContext provides failingContext) {
                TrindadeTheme { AssaiCalculatorScreen(providedViewModel = vm) }
            }
        }

        composeRule.onNodeWithText(copy(R.string.whatsapp_send_button)).performScrollTo().performClick()

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.action_result_error)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.open_app_failed)).assertIsDisplayed()
    }
}
