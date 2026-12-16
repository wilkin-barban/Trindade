package com.trindade.app.reports

import android.content.Context
import androidx.compose.ui.platform.ClipboardManager
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.R
import com.trindade.app.ui.UiText
import com.trindade.app.contract.models.MassasReportDayView
import com.trindade.app.contract.models.ReportReceipts
import com.trindade.app.contract.models.ReportReceiptsReceiptsInner
import com.trindade.app.contract.models.ReportResponseReport
import com.trindade.app.ui.theme.TrindadeTheme
import java.math.BigDecimal
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.contextual
import com.trindade.app.network.BigDecimalSerializer
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The detail screen's way into the edit surface, rendered rather than read.
 *
 * The screen is rendered with a state built by hand -- no ViewModel, no Hilt -- which is what its
 * stateless shape is for: it takes a `ReportDetailViewModel.UiState` and plain callbacks, so what is
 * under test is what the screen does with that state. What it does with `canEdit` and `readOnly` is the
 * claim: the whole report edit work turned on one rule, "a report the server did not mark editable is
 * read-only", and `canEdit = true` beside `readOnly = true` is an answer the server really can send --
 * the two are independent flags on the wire. A detail that read `canEdit` on its own would offer the way
 * in on exactly that report, and the edit surface, reading the explicit refusal first, would draw it with
 * no save at all: an action whose only possible outcome is the screen it opens doing nothing.
 *
 * The unit's own lanes could not see it. The edit screen's lane proves D6 from a report the two flags
 * already agree about, and the view model's lane proves the predicate's answer -- neither of them draws
 * the detail, so neither can see the detail and the edit surface answering one question two ways. That
 * is what puts this file in the rendered lane, and what the tests below divide between them: one leg is
 * the contradictory answer, and the others are what make it mean something.
 *
 * Three things about the file are the lane's own conventions, and they are the same three the other
 * screens' tests state:
 *
 *  * `GraphicsMode.NATIVE` is what makes the rendering real: text is measured by the framework's layout
 *    instead of by a shadow that returns a constant, and "displayed" turns on a node's size.
 *  * The copy is looked up from the resources the app ships -- `copy(R.string.x)` -- rather than typed
 *    here, so a change to a label fails this test instead of passing silently against a stale
 *    expectation.
 *  * Each test renders once, because a `ComposeContentTestRule` draws one composition. The legs are
 *    therefore separate tests rather than re-renders, and the answer legs are not decoration: "the action
 *    does not exist" is also true of a screen that drew nothing at all, which is why every test asserts
 *    the way back as well.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w400dp-h1000dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReportDetailScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    /** One string this screen draws, looked up rather than typed. */
    private fun copy(id: Int): String = context.getString(id)

    /**
     * The report the state carries, with the two flags the screen's rule is about passed straight
     * through -- including as null, which is the shape the second test needs.
     *
     * Built on the fake's own created report so the fields these tests do not care about keep the shape
     * the server sends instead of a hand-built near-copy of it.
     */
    private fun report(canEdit: Boolean?, readOnly: Boolean?): ReportResponseReport =
        FakeReportsApi.createdReport().copy(canEdit = canEdit, readOnly = readOnly)

    /**
     * The state the screen has to be handed to compose at all, and nothing more than that.
     *
     * Every field below is one the screen reads while composing, which is why none of them can be left to
     * a default here:
     *
     *  * `report` -- the whole contents block is drawn from it: `turno.value` and `reportDate` in the
     *    heading, `user.displayName` under it, and one row per `items` entry and per `temperatures`
     *    entry.
     *  * `photos` -- the count in the photos heading, and one row per photo.
     *  * `loading` false and `message` null -- the message line is drawn when the state carries one, and
     *    a state that carried a sentence would be a second thing on screen.
     *  * `uploadingPhoto` false, `exportText` null and `loadingExport` false -- the add-photo action reads
     *    the first (through `canAddPhoto`), and the export section reads the other two.
     *
     * The report is deliberately empty: no items, no temperatures and -- per the photos field -- no
     * photos. That keeps the fixture to what the edit action's rule needs, and the fields the contracts
     * require are the ones the fake's own created report already fills, so the report stays the shape the
     * server sends. `reportId` is the one field not listed above, because nothing on this screen draws
     * it; it is set from the report anyway rather than left at its default, so the state is one the app
     * could really have produced.
     */
    private fun state(
        report: ReportResponseReport,
        massasDay: MassasReportDayView? = null,
        receipts: ReportReceipts? = null,
    ) = ReportDetailViewModel.UiState(
        reportId = report.id,
        loading = false,
        report = report,
        photos = emptyList(),
        uploadingPhoto = false,
        exportText = null,
        loadingExport = false,
        message = null,
        massasDay = massasDay,
        receipts = receipts,
    )

    /**
     * An empty day, decoded rather than constructed.
     *
     * The contract's types carry every field as required, which is right on the wire and noise in a test
     * that only cares that a day with nothing recorded still draws. Decoding keeps this file from having to
     * be edited every time the server adds a count.
     */
    private fun emptyDay(date: String): MassasReportDayView = Json { serializersModule = SerializersModule {
        contextual(BigDecimal::class, BigDecimalSerializer)
    } }.decodeFromString(
        """
        {
          "date": "$date",
          "operators": [],
          "products": [],
          "totalBoxes": 0,
          "totalUnits": 0,
          "balance": {
            "producedUnits": 0,
            "producedBoxes": 0,
            "registeredUnits": 0,
            "registeredBoxes": 0,
            "differenceUnits": 0,
            "reconciledSeats": 0,
            "pendingSeats": 0
          },
          "reconciledEntLans": []
        }
        """.trimIndent(),
    )

    private lateinit var clipboard: ClipboardManager

    /** The screen as the route draws it, with no-op callbacks unless the test observes export. */
    /**
     * Renders the screen. `onLoadExport` is deliberately the **last** parameter: every existing test passes
     * its callback as a trailing lambda, and a Kotlin trailing lambda binds to the final parameter, so a new
     * parameter appended after this one would silently take every one of those lambdas away from the load
     * action. New callbacks go before it, and the tests that use them name them.
     */
    private fun render(
        state: ReportDetailViewModel.UiState,
        onShareExport: () -> Unit = {},
        onLoadExport: () -> Unit = {},
    ) {
        composeRule.setContent {
            clipboard = LocalClipboardManager.current
            TrindadeTheme {
                ReportDetailScreen(
                    state = state,
                    onAddPhoto = {},
                    onDeletePhoto = {},
                    onLoadExport = onLoadExport,
                    onShareExport = onShareExport,
                    onEdit = {},
                    onBack = {},
                )
            }
        }
    }

    /**
     * The contradictory answer the server can send, and the defect this file exists for: `canEdit` says
     * yes on its own, the explicit `readOnly` says no, and the way in must not be drawn.
     *
     * `assertDoesNotExist` rather than a disabled or absent assertion of some other shape, and the
     * difference is the same one the edit screen's own D6 test draws: a way in that is drawn and then
     * leads to a screen with no save is worse than no way in, because the operator is told the edit
     * exists and that something would have to change for it. The explicit flag is the server's answer
     * about the edit window, and it is the one that wins.
     *
     * The way back is asserted beside it so this leg cannot pass on an empty screen: `assertDoesNotExist`
     * is satisfied by a composition that drew nothing at all, and a run in which the screen failed to
     * compose is not a run in which the rule held.
     */
    @Test
    fun `a report the server refuses draws no way into the edit surface, even when canEdit says otherwise`() {
        render(state(report(canEdit = true, readOnly = true)))

        composeRule.onNodeWithText(copy(R.string.report_back)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_edit)).assertDoesNotExist()
    }

    /**
     * The other side of the same rule, and what makes the assertion above say something: an explicit
     * `canEdit = true` with no `readOnly` at all is one of the two editable shapes, and the way in is drawn.
     *
     * An absent `readOnly` is the case the predicate treats as "not refused" rather than as an absence to
     * fall back to, and it is the shape the server actually produces for an editable report -- the two
     * flags are optional in the contract, so a report that was explicitly marked editable is the one this
     * test hands over. A screen that withheld the action whenever either flag was absent would pass the
     * test above and fail this one.
     */
    @Test
    fun `a report the server marks editable draws the way into the edit surface`() {
        render(state(report(canEdit = true, readOnly = null)))

        composeRule.onNodeWithText(copy(R.string.report_back)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_edit)).assertIsDisplayed()
    }

    @Test
    fun `draws the day's massas card when the report has a day`() {
        render(
            state(
                report = report(canEdit = false, readOnly = true),
                massasDay = emptyDay("2026-10-29"),
            ),
        )

        // The cards are permanent and by date, so a day with nothing recorded still says so rather than
        // leaving a blank space where the operator expects the production of that day. Cada bloque tiene su
        // tarjeta desde la separación de la tarjeta única.
        composeRule.onNodeWithText(copy(R.string.report_massas_day_title)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_massas_day_empty)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_receipts_title)).assertIsDisplayed()
    }

    /**
     * The widened branch, and the shape a detail reading `canEdit` on its own would miss from the other
     * side: an explicit `readOnly = false` is the server saying the report may be edited and it decides on
     * its own, so the way in is drawn with `canEdit` absent entirely.
     *
     * The predicate is the web's own `readOnly ?? !canEdit`, which never consults `canEdit` once `readOnly`
     * is present. A detail that required `canEdit = true` beside it would withhold the action on exactly
     * the report the edit surface draws a save for -- the contradiction between the two screens this file
     * exists to catch, arriving from the side the predicate's own prose used to leave out.
     */
    @Test
    fun `a report the server marks not read-only draws the way in with no canEdit at all`() {
        render(state(report(canEdit = null, readOnly = false)))

        composeRule.onNodeWithText(copy(R.string.report_back)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.report_edit)).assertIsDisplayed()
    }

    @Test
    fun `general loading leaves export loading enabled and invokes its callback once`() {
        var loads = 0
        render(state(report(canEdit = true, readOnly = false)).copy(loading = true)) { loads++ }

        composeRule.onNodeWithText(copy(R.string.export_load))
            .performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        composeRule.onNodeWithText(copy(R.string.export_copy)).assertDoesNotExist()
        composeRule.runOnIdle { assertEquals(1, loads) }
    }

    @Test
    fun `pending export without a payload disables loading and offers no copy`() {
        var loads = 0
        render(state(report(canEdit = true, readOnly = false)).copy(loadingExport = true)) { loads++ }

        composeRule.onNodeWithText(copy(R.string.export_load))
            .performScrollTo().assertIsDisplayed().assertIsNotEnabled().performClick()
        composeRule.onNodeWithText(copy(R.string.export_copy)).assertDoesNotExist()
        composeRule.runOnIdle { assertEquals(0, loads) }
    }

    @Test
    fun `the export payload offers the share the report's own text is for`() {
        val payload = "  Relatório — café 汉字\n\tsegunda linha  \n"
        var shares = 0
        render(
            state = state(report(canEdit = true, readOnly = false)).copy(exportText = payload),
            onShareExport = { shares++ },
        )

        // The action sits with the payload it sends, and the payload is the server's own text rather than
        // anything this screen assembled.
        composeRule.onNodeWithText(copy(R.string.export_share_text))
            .performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        composeRule.waitForIdle()
        assertEquals(1, shares)
    }

    @Test
    fun `export payload displays whitespace unicode and newlines verbatim with copy enabled`() {
        val payload = "  Relatório — café 漢字\n\tsegunda linha  \n"
        render(state(report(canEdit = true, readOnly = false)).copy(exportText = payload))

        composeRule.onNodeWithText(payload, substring = false)
            .performScrollTo().assertIsDisplayed().assertTextEquals(payload)
        composeRule.onNodeWithText(copy(R.string.export_copy))
            .performScrollTo().assertIsDisplayed().assertIsEnabled()
    }

    @Test
    fun `copy replaces existing clipboard content with the exact export payload`() {
        val payload = "  Relatório — café 漢字\n\tsegunda linha  \n"
        render(state(report(canEdit = true, readOnly = false)).copy(exportText = payload))
        composeRule.runOnIdle {
            clipboard.setText(AnnotatedString("existing clipboard sentinel"))
            assertEquals("existing clipboard sentinel", clipboard.getText()?.text)
        }

        composeRule.onNodeWithText(copy(R.string.export_copy))
            .performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        composeRule.runOnIdle { assertEquals(AnnotatedString(payload), clipboard.getText()) }
    }

    @Test
    fun `prior export remains visible and copiable while a new export is pending`() {
        val payload = "  Export anterior — café\nsegunda linha  \n"
        var loads = 0
        render(
            state(report(canEdit = true, readOnly = false)).copy(
                exportText = payload,
                loadingExport = true,
            ),
        ) { loads++ }
        composeRule.runOnIdle { clipboard.setText(AnnotatedString("prior export sentinel")) }

        composeRule.onNodeWithText(copy(R.string.export_load))
            .performScrollTo().assertIsDisplayed().assertIsNotEnabled().performClick()
        composeRule.onNodeWithText(payload, substring = false)
            .performScrollTo().assertIsDisplayed().assertTextEquals(payload)
        composeRule.onNodeWithText(copy(R.string.export_copy))
            .performScrollTo().assertIsDisplayed().assertIsEnabled().performClick()
        composeRule.runOnIdle {
            assertEquals(0, loads)
            assertEquals(AnnotatedString(payload), clipboard.getText())
        }
    }

    @Test
    fun `navigation back and edit actions meet 48dp touch target bounds and invoke callbacks`() {
        var backed = 0
        var edited = 0
        composeRule.setContent {
            TrindadeTheme {
                ReportDetailScreen(
                    state = state(report(canEdit = true, readOnly = false)),
                    onAddPhoto = {},
                    onDeletePhoto = {},
                    onLoadExport = {},
                    onShareExport = {},
                    onEdit = { edited++ },
                    onBack = { backed++ },
                )
            }
        }

        val backNode = composeRule.onNodeWithText(copy(R.string.report_back))
        backNode.assertIsDisplayed()
        val backBounds = backNode.getUnclippedBoundsInRoot()
        assertTrue(
            "Back height must be >= 48dp but was ${backBounds.bottom - backBounds.top}",
            backBounds.bottom - backBounds.top >= 48.dp,
        )
        assertTrue(
            "Back width must be >= 48dp but was ${backBounds.right - backBounds.left}",
            backBounds.right - backBounds.left >= 48.dp,
        )
        backNode.performClick()
        assertEquals(1, backed)

        val editNode = composeRule.onNodeWithText(copy(R.string.report_edit))
        editNode.assertIsDisplayed()
        val editBounds = editNode.getUnclippedBoundsInRoot()
        assertTrue(
            "Edit height must be >= 48dp but was ${editBounds.bottom - editBounds.top}",
            editBounds.bottom - editBounds.top >= 48.dp,
        )
        assertTrue(
            "Edit width must be >= 48dp but was ${editBounds.right - editBounds.left}",
            editBounds.right - editBounds.left >= 48.dp,
        )
        editNode.performClick()
        assertEquals(1, edited)
    }

    @Test
    fun `FROM_HISTORY mode in ReportDetailRoute shows ShareCard with Volver and no Editar or Copiar`() {
        val fakeApi = FakeReportsApi(exportToReturn = "RELATORIO TEXT")
        val noOpCompressor = object : PhotoCompressor {
            override suspend fun compressToJpeg(path: String): ByteArray? = null
        }
        val vm = ReportDetailViewModel(
            ReportsRepository(fakeApi),
            noOpCompressor,
        )
        var backed = 0
        composeRule.setContent {
            TrindadeTheme {
                ReportDetailRoute(
                    reportId = 1,
                    mode = com.trindade.app.ui.components.ShareCardMode.FROM_HISTORY,
                    onEdit = {},
                    onBack = { backed++ },
                    providedViewModel = vm,
                )
            }
        }

        composeRule.onNodeWithText(copy(R.string.share_card_back)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.share_card_edit)).assertDoesNotExist()
        composeRule.onNodeWithText(copy(R.string.export_copy)).assertDoesNotExist()

        composeRule.onNodeWithText(copy(R.string.share_card_back)).performClick()
        assertEquals(1, backed)
    }

    @Test
    fun `SAVED mode in ReportDetailRoute shows ShareCard with Editar and Cerrar`() {
        val fakeApi = FakeReportsApi(exportToReturn = "RELATORIO TEXT")
        val noOpCompressor = object : PhotoCompressor {
            override suspend fun compressToJpeg(path: String): ByteArray? = null
        }
        val vm = ReportDetailViewModel(
            ReportsRepository(fakeApi),
            noOpCompressor,
        )
        var edited = 0
        var closed = 0
        composeRule.setContent {
            TrindadeTheme {
                ReportDetailRoute(
                    reportId = 1,
                    mode = com.trindade.app.ui.components.ShareCardMode.SAVED,
                    onEdit = { edited++ },
                    onBack = { closed++ },
                    providedViewModel = vm,
                )
            }
        }

        composeRule.onNodeWithText(copy(R.string.share_card_edit)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.share_card_close)).assertIsDisplayed()

        composeRule.onNodeWithText(copy(R.string.share_card_edit)).performClick()
        assertEquals(1, edited)

        composeRule.onNodeWithText(copy(R.string.share_card_close)).performClick()
        assertEquals(1, closed)
    }

    @Test
    fun `clicking add photo opens camera and gallery chooser dialog`() {
        render(state(report(canEdit = true, readOnly = false)))

        composeRule.onNodeWithText(copy(R.string.report_photo_add)).performScrollTo().performClick()

        composeRule.onNodeWithTag("report-photo-camera").assertIsDisplayed()
        composeRule.onNodeWithTag("report-photo-gallery").assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.salida_photo_take)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.salida_photo_gallery)).assertIsDisplayed()
    }

    @Test
    fun `state message renders inside modal ActionResultDialog instead of inline list text`() {
        render(
            state(report(canEdit = true, readOnly = false)).copy(
                message = UiText.of(R.string.report_error_offline),
            ),
        )

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNode(
            hasAnyAncestor(isDialog()) and hasText(copy(R.string.report_error_offline)),
        ).assertIsDisplayed()
        composeRule.onAllNodesWithText(copy(R.string.report_error_offline)).assertCountEquals(1)
    }

    @Test
    fun `clicking copy export shows confirmation ActionResultDialog`() {
        val payload = "Relatório texto teste"
        render(
            state(report(canEdit = true, readOnly = false)).copy(exportText = payload),
        )

        composeRule.onNodeWithText(copy(R.string.export_copy)).performScrollTo().performClick()

        composeRule.onNode(isDialog()).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.action_result_success)).assertIsDisplayed()
        composeRule.onNodeWithText(copy(R.string.share_note_copied)).assertIsDisplayed()
    }
}
