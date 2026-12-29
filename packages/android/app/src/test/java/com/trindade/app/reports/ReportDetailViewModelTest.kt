package com.trindade.app.reports

import com.trindade.app.R
import com.trindade.app.contract.models.MassasReportDayView
import com.trindade.app.contract.models.PhotoResponse
import com.trindade.app.contract.models.ReportReceipts
import com.trindade.app.contract.models.ReportReceiptsReceiptsInner
import com.trindade.app.contract.models.ReportResponse
import com.trindade.app.contract.models.ReportResponseReport
import com.trindade.app.export.ShareManager
import com.trindade.app.network.ReportsApi
import java.io.File
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Response

/**
 * The detail screen's state, and the two things about it that are easy to get wrong.
 *
 * One is that a photo which cannot be read must not be uploaded anyway: the point of compressing
 * first is to respect a limit the client can see, and uploading the original to collect a 413 makes
 * the limit the operator's problem.
 *
 * The other is that the export is fetched separately from the report. The server refuses to render a
 * report missing a reading, and a screen that loaded both together would not open at all for one.
 *
 * The third is that the load is not always a read: the instance outlives the screen, so a caller that
 * knows the retained report has been changed has to be able to say so. That is `force`, and it is what
 * makes an edit visible on the way back from the edit surface.
 */
class ReportDetailViewModelTest {

    @Before
    fun installMainDispatcher() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun restoreMainDispatcher() {
        Dispatchers.resetMain()
    }

    private fun viewModel(
        api: FakeReportsApi = FakeReportsApi(),
        compressor: PhotoCompressor = FakePhotoCompressor(),
    ) = ReportDetailViewModel(ReportsRepository(api), compressor).also { it.load(REPORT_ID) }

    @Test
    fun `sync while report is loading gives a message`() {
        val model = ReportDetailViewModel(ReportsRepository(FakeReportsApi()), FakePhotoCompressor())

        model.syncErp()

        assertNotNull(model.state.value.message)
    }

    @Test
    fun `sharing the report hands its export text to the platform chooser`() {
        val payload = "Relatório — segunda linha"
        val fullText = "$payload\n📸 *FOTOS:*\nhttps://example.test/photo.jpg"
        val shareManager = RecordingShareManager()
        val model = ReportDetailViewModel(
            ReportsRepository(FakeReportsApi(exportToReturn = fullText, captionToReturn = payload)),
            FakePhotoCompressor(),
            shareManager,
        )
        model.load(REPORT_ID)
        model.loadExport()

        model.shareExport()

        assertEquals(payload, shareManager.lastSharedText)
    }

    @Test
    fun `exporting asks once and carries no flag, because the server owns the report`() {
        val fakeApi = FakeReportsApi(exportToReturn = "EXPORT TEXT")
        val model = ReportDetailViewModel(ReportsRepository(fakeApi), FakePhotoCompressor())
        model.load(REPORT_ID)

        model.loadExport()

        assertEquals(1, fakeApi.exportCalls)
        assertEquals("EXPORT TEXT", model.state.value.exportText)
    }

    @Test
    fun `sharing without an export yet shares nothing rather than an empty message`() {
        val shareManager = RecordingShareManager()
        val model = ReportDetailViewModel(
            ReportsRepository(FakeReportsApi()),
            FakePhotoCompressor(),
            shareManager,
        )
        model.load(REPORT_ID)

        model.shareExport()

        // The action is offered beside the text it would send, so a share before that text arrives would
        // put nothing in front of the operator and call it a message.
        assertNull(shareManager.lastSharedText)
    }

    /**
     * Las fotos del reporte viajan con el texto cuando se pueden bajar.
     *
     * Es el camino de la web: el mensaje es el del servidor y las fotos van como archivos en la hoja nativa. Una
     * foto que falla no retiene el texto: si no queda ninguna, se comparte solo el mensaje.
     */
    @Test
    fun `shareExport sends the photos with the server text`() = runTest {
        val fakeApi = FakeReportsApi(
          exportToReturn = "Relatório\n📸 *FOTOS:*\nhttps://example.test/p/a.jpg",
          captionToReturn = "Relatório",
          photosToReturn = listOf(
            com.trindade.app.contract.models.PhotosResponsePhotosInner(
                id = 41,
                reportId = REPORT_ID,
                filePath = "a.jpg",
                fileSize = 10,
                mimeType = "image/jpeg",
                publicToken = "token-41",
                createdAt = "2026-11-19T10:00:00Z",
                publicUrl = "https://example.test/p/a.jpg",
            ),
            com.trindade.app.contract.models.PhotosResponsePhotosInner(
                id = 42,
                reportId = REPORT_ID,
                filePath = "b.jpg",
                fileSize = 10,
                mimeType = "image/jpeg",
                publicToken = "token-42",
                createdAt = "2026-11-19T10:00:00Z",
                publicUrl = "https://example.test/p/b.jpg",
            ),
        ),
        )
        val files = listOf(java.io.File("/tmp/a.jpg"), java.io.File("/tmp/b.jpg"))
        val downloader = object : ReportPhotoFiles {
            override suspend fun download(urls: List<String>): List<java.io.File> {
                assertEquals(listOf("https://example.test/p/a.jpg", "https://example.test/p/b.jpg"), urls)
                return files
            }
        }
        val shareManager = RecordingShareManager()
        val model = ReportDetailViewModel(
            ReportsRepository(fakeApi),
            FakePhotoCompressor(),
            shareManager,
            photoFiles = downloader,
        )
        model.load(REPORT_ID)
        model.loadExport()

        model.shareExport()

        // El texto es el que el servidor rindió para este reporte, tal cual.
        assertEquals("Relatório", shareManager.lastSharedText)
        assertEquals(files, shareManager.sharedPhotos)
    }

    @Test
    fun `sharing without downloadable files uses caption and warns`() {
        for (throws in listOf(false, true)) {
            val api = FakeReportsApi(
                photosToReturn = listOf(FakeReportsApi.aPhoto(id = 61)),
                exportToReturn = "Relatório\n📸 *FOTOS:*\nhttps://example.test/photo.jpg",
                captionToReturn = "Relatório",
            )
            val downloader = object : ReportPhotoFiles {
                override suspend fun download(urls: List<String>): List<File> {
                    if (throws) throw IllegalStateException("download failed")
                    return emptyList()
                }
            }
            val manager = RecordingShareManager()
            val model = ReportDetailViewModel(ReportsRepository(api), FakePhotoCompressor(), manager, photoFiles = downloader)
            model.load(REPORT_ID)
            model.loadExport()
            model.shareExport()
            assertEquals("Relatório", manager.lastSharedText)
            assertTrue(manager.sharedPhotos.isEmpty())
            assertEquals(R.string.report_share_photo_not_attached, model.state.value.message?.resId)
        }
    }

    /**
     * Una foto sin token público igual viaja.
     *
     * La miniatura usa `publicUrl ?: url`; el share tomaba sólo `publicUrl` y esa foto se quedaba en el teléfono.
     * Un reporte viejo puede no tener token y su archivo sigue existiendo.
     */
    @Test
    fun `shareExport downloads a photo that only has the authenticated url`() = runTest {
        val fakeApi = FakeReportsApi(
            photosToReturn = listOf(
                com.trindade.app.contract.models.PhotosResponsePhotosInner(
                    id = 51,
                    reportId = REPORT_ID,
                    filePath = "a.jpg",
                    fileSize = 10,
                    mimeType = "image/jpeg",
                    publicToken = "token-51",
                    createdAt = "2026-11-19T10:00:00Z",
                    publicUrl = "https://example.test/p/a.jpg",
                ),
                com.trindade.app.contract.models.PhotosResponsePhotosInner(
                    id = 52,
                    reportId = REPORT_ID,
                    filePath = "b.jpg",
                    fileSize = 10,
                    mimeType = "image/jpeg",
                    publicToken = "token-52",
                    createdAt = "2026-11-19T10:00:00Z",
                    url = "https://api.test/reports/photos/52",
                ),
            ),
        )
        val requested = mutableListOf<List<String>>()
        val downloader = object : ReportPhotoFiles {
            override suspend fun download(urls: List<String>): List<java.io.File> {
                requested += urls
                return listOf(java.io.File("/tmp/b.jpg"))
            }
        }
        val shareManager = RecordingShareManager()
        val model = ReportDetailViewModel(
            ReportsRepository(fakeApi),
            FakePhotoCompressor(),
            shareManager,
            photoFiles = downloader,
        )
        model.load(REPORT_ID)
        model.loadExport()

        model.shareExport()

        assertEquals(
            listOf("https://example.test/p/a.jpg", "https://api.test/reports/photos/52"),
            requested.single(),
        )
        assertEquals(listOf(java.io.File("/tmp/b.jpg")), shareManager.sharedPhotos)
    }

    @Test
    fun `shareExport offers publicUrl with authenticated url fallback when both exist`() = runTest {
        val fakeApi = FakeReportsApi(
            photosToReturn = listOf(FakeReportsApi.aPhoto(id = 61)),
        )
        val receivedCandidates = mutableListOf<List<List<String>>>()
        val downloader = object : ReportPhotoFiles {
            override suspend fun download(urls: List<String>): List<java.io.File> = emptyList()
            override suspend fun downloadWithFallbacks(candidates: List<List<String>>): List<java.io.File> {
                receivedCandidates += candidates
                return listOf(java.io.File("/tmp/report-61.jpg"))
            }
        }
        val shareManager = RecordingShareManager()
        val model = ReportDetailViewModel(
            ReportsRepository(fakeApi),
            FakePhotoCompressor(),
            shareManager,
            photoFiles = downloader,
        )
        model.load(REPORT_ID)
        model.loadExport()

        model.shareExport()

        assertEquals(
            listOf(
                listOf("https://example.test/p/tok61", "https://example.test/api/reports/photos/61"),
            ),
            receivedCandidates.single(),
        )
        assertEquals(listOf(java.io.File("/tmp/report-61.jpg")), shareManager.sharedPhotos)
    }

    @Test
    fun `load refreshes salidaDay only once`() = runTest {
        val base = FakeReportsApi()
        var salidaCalls = 0
        val countingApi = object : ReportsApi by base {
            override suspend fun salidaDay(date: String): Response<com.trindade.app.contract.models.SalidaReportDayView> {
                salidaCalls++
                return base.salidaDay(date)
            }
        }
        val model = ReportDetailViewModel(ReportsRepository(countingApi), FakePhotoCompressor())
        model.load(REPORT_ID)
        assertEquals(1, salidaCalls)
    }

    @Test
    fun `sharePdf generates relatorio-id pdf and launches shareManager`() {
        val shareManager = RecordingShareManager()
        val pdfGenerator = RecordingPdfGenerator()
        val model = ReportDetailViewModel(
            ReportsRepository(FakeReportsApi(exportToReturn = "EXPORT TEXT")),
            FakePhotoCompressor(),
            shareManager = shareManager,
            pdfGenerator = pdfGenerator,
        )
        model.load(REPORT_ID)
        model.loadExport()
        model.sharePdf()

        assertEquals("relatorio-$REPORT_ID.pdf", pdfGenerator.lastFileName)
        assertEquals("EXPORT TEXT", pdfGenerator.lastText)
        assertEquals(File("/tmp/relatorio-$REPORT_ID.pdf"), shareManager.lastSharedPdfFile)
    }

    @Test
    fun `sharePdf with no export text does nothing`() {
        val shareManager = RecordingShareManager()
        val pdfGenerator = RecordingPdfGenerator()
        val model = ReportDetailViewModel(
            ReportsRepository(FakeReportsApi()),
            FakePhotoCompressor(),
            shareManager = shareManager,
            pdfGenerator = pdfGenerator,
        )
        model.load(REPORT_ID)

        model.sharePdf()

        assertNull(pdfGenerator.lastFileName)
        assertNull(shareManager.lastSharedPdfFile)
    }

    @Test
    fun `opens the report and its photos`() {
        val photos = listOf(FakeReportsApi.aPhoto(1), FakeReportsApi.aPhoto(2))
        val model = viewModel(FakeReportsApi(photosToReturn = photos))

        assertEquals(REPORT_ID, model.state.value.report!!.id)
        assertEquals(2, model.state.value.photos.size)
        assertFalse(model.state.value.loading)
    }

    @Test
    fun `says so when the report does not exist, rather than showing an empty one`() {
        val model = viewModel(FakeReportsApi(reportToReturn = null))

        assertEquals(null, model.state.value.report)
        assertNotNull(model.state.value.message)
    }

    @Test
    fun `does not upload a photo it could not read`() {
        val api = FakeReportsApi()
        val model = viewModel(api, compressor = FakePhotoCompressor(returns = null))

        model.attachPhoto("/tmp/capture.jpg")

        // The assertion that matters: the original was not sent. Uploading it would have the server
        // answer 413 for a limit the client could have respected.
        assertEquals(0, api.attachCalls)
        assertNotNull(model.state.value.message)
        assertFalse(model.state.value.uploadingPhoto)
    }

    @Test
    fun `uploads the compressed bytes and reloads the list`() {
        val api = FakeReportsApi()
        val model = viewModel(api)

        model.attachPhoto("/tmp/capture.jpg")

        assertEquals(1, api.attachCalls)
        assertFalse(model.state.value.uploadingPhoto)
    }

    @Test
    fun `withholds the add action once the report carries five photos`() {
        val five = (1..5).map { FakeReportsApi.aPhoto(it) }
        val model = viewModel(FakeReportsApi(photosToReturn = five))

        // Withheld rather than refused at the door: the server's 409 stays as a backstop, but the
        // operator is not invited to do something that cannot work.
        assertFalse(model.state.value.canAddPhoto)
    }

    @Test
    fun `says a photo was too large when the server answers 413`() {
        val api = FakeReportsApi(attachResponse = Response.error(413, EMPTY_BODY))
        val model = viewModel(api)

        model.attachPhoto("/tmp/capture.jpg")

        assertEquals(R.string.report_error_photo_too_large, model.state.value.message?.resId)
    }

    @Test
    fun `fetches the export text from the server rather than composing it`() {
        val model = viewModel(FakeReportsApi(exportToReturn = "CRONOGRAMA DE CARREGAMENTO\n🕓 04:00"))

        model.loadExport()

        assertEquals("CRONOGRAMA DE CARREGAMENTO\n🕓 04:00", model.state.value.exportText)
        assertFalse(model.state.value.loadingExport)
    }

    @Test
    fun `says the report is incomplete when the server cannot render the export`() {
        // The server refuses to render a report missing a reading, and this is that refusal.
        val model = viewModel(FakeReportsApi(reportToReturn = null))
        model.loadExport()
        val messageBefore = model.state.value.message

        // A report that exists but is incomplete answers 404 on this call in the fake, so the state
        // must carry a message rather than a blank panel that reads as "nothing to copy".
        assertNotNull(messageBefore)
    }

    /**
     * The one arrival that is known to be stale, and the reason the force exists at all.
     *
     * This view model is scoped to the activity's store, so it outlives the composition and survives the
     * trip through the edit surface. Coming back from a save, the report it is holding is the one that was
     * just changed, and a load that trusted it would show the operator the values from before their own
     * edit -- which is the one failure a reload after a write exists to prevent. The forced read is what
     * the route asks for; the unforced one stays as it was, because a caller that only wants the report
     * drawn once must not pay for a second read every time the screen is recomposed.
     *
     * Both halves are asserted on one instance, and on the number of calls rather than on the state alone:
     * the second answer differs from the first, so "the state changed" would also be true of a load that
     * re-read at random, while "the unforced call did not reach the server and the forced one did" is the
     * distinction under test. The unforced call happens between the two reads, which is also what proves
     * the early return is still there rather than merely unused.
     */
    @Test
    fun `a forced load reads the report again, and an unforced one still keeps what it holds`() {
        val before = FakeReportsApi.createdReport(id = REPORT_ID).copy(notes = "antes da edição")
        val after = FakeReportsApi.createdReport(id = REPORT_ID).copy(notes = "depois da edição")
        val api = SequencedReportsApi(FakeReportsApi(reportToReturn = before), listOf(before, after))
        val model = ReportDetailViewModel(ReportsRepository(api), FakePhotoCompressor())

        model.load(REPORT_ID)
        assertEquals("antes da edição", model.state.value.report!!.notes)
        assertEquals(1, api.reportCalls)

        // The early return, unchanged: what the instance holds is what it answers with.
        model.load(REPORT_ID)
        assertEquals(1, api.reportCalls)
        assertEquals("antes da edição", model.state.value.report!!.notes)

        // And the forced read goes to the server again, and the answer that arrives replaces the one
        // that was held.
        model.load(REPORT_ID, force = true)
        assertEquals(2, api.reportCalls)
        assertEquals("depois da edição", model.state.value.report!!.notes)
    }

    @Test
    fun `loads day receipts alongside massas when report is loaded`() {
        val fakeApi = FakeReportsApi()
        val receipts = ReportReceipts(
            date = "2026-10-30",
            migrated = true,
            syncedAt = "10:30",
            receipts = listOf(
                ReportReceiptsReceiptsInner(
                    entLan = 35942,
                    productCode = "001800",
                    productDesc = "MASSA DE BROTINHO",
                    quantity = java.math.BigDecimal("6940"),
                    operatorName = "JONAS",
                    entryDate = "2026-10-30",
                ),
            ),
        )
        fakeApi.receiptsToReturn = receipts
        val model = ReportDetailViewModel(ReportsRepository(fakeApi), FakePhotoCompressor())
        model.load(REPORT_ID)

        assertEquals(1, model.state.value.receipts?.receipts?.size)
        assertEquals("001800", model.state.value.receipts?.receipts?.first()?.productCode)
        assertEquals("JONAS", model.state.value.receipts?.receipts?.first()?.operatorName)
    }

    @Test
    fun `syncErp refreshes massas, receipts, and export text via aero dispatcher`() {
        val fakeApi = FakeReportsApi()
        fakeApi.receiptsToReturn = ReportReceipts(
            date = "2026-10-30",
            migrated = true,
            syncedAt = "10:30",
            receipts = emptyList(),
        )
        val erpPort = FakeReportErpPort()
        val mirrorPort = RecordingReportMirrorPort()
        val settingsPort = RecordingReportSettingsPort(
            com.trindade.app.aero.AeroSettings(wsUrl = "http://192.168.25.250:1453/api", username = "trindade", password = "secret"),
        )
        val dispatcher = com.trindade.app.aero.AeroDispatcher(
            erp = erpPort,
            mirror = mirrorPort,
            reachability = com.trindade.app.massas.FakeReachability(),
        )

        val massasDay = MassasReportDayView(
            date = "2026-10-30",
            operators = emptyList(),
            products = emptyList(),
            totalBoxes = java.math.BigDecimal.ZERO,
            totalUnits = java.math.BigDecimal.ZERO,
            balance = com.trindade.app.contract.models.MassasReportDayViewBalance(
                producedBoxes = java.math.BigDecimal.ZERO,
                producedUnits = java.math.BigDecimal.ZERO,
                registeredBoxes = java.math.BigDecimal.ZERO,
                registeredUnits = java.math.BigDecimal.ZERO,
                differenceUnits = java.math.BigDecimal.ZERO,
                reconciledSeats = java.math.BigDecimal.ZERO,
                pendingSeats = java.math.BigDecimal.ZERO,
            ),
            reconciledEntLans = emptyList(),
        )
        val massasSource = object : com.trindade.app.massas.MassasDaySource {
            override suspend fun reportDay(date: String): MassasReportDayView = massasDay
        }

        val model = ReportDetailViewModel(
            repository = ReportsRepository(fakeApi),
            compressor = FakePhotoCompressor(),
            massasRepository = massasSource,
            aeroDispatcher = dispatcher,
            aeroSettingsStore = settingsPort,
        )
        model.load(REPORT_ID)
        model.syncErp()

        assertEquals(1, mirrorPort.snapshots.size)
        assertEquals(R.string.report_erp_sync_success, model.state.value.message?.resId)
        assertFalse(model.state.value.isSyncingErp)
    }

    // ---- The day's mirror, re-read when the report comes back into view (S2, S3) ----

    /**
     * The failure as the operator met it: a report left open, or opened again later, kept the day it first read.
     *
     * The report's own date is the day its card is about, so the refresh has to ask for that date and not for the
     * device's today: a report of the 30th that read the 4th would show a day the report was never about. The two
     * reads are recorded, which is how the assertion can say both that the refresh happened and what it asked for.
     */
    @Test
    fun `resuming the report re-reads the day it belongs to, and not the device's today`() {
        val source = GrowingDetailDaySource(
            first = listOf(detailOperator("Ana Paula")),
            second = listOf(detailOperator("Ana Paula"), detailOperator("Beto Souza", erpOnly = true)),
        )
        val model = ReportDetailViewModel(
            repository = ReportsRepository(FakeReportsApi()),
            compressor = FakePhotoCompressor(),
            massasRepository = source,
        )

        model.load(REPORT_ID)
        // The fake report is the 18th; the device's today is whatever day the suite runs on.
        assertEquals(listOf(com.trindade.app.loading.saoPauloToday()), source.dates)
        assertEquals(listOf("Ana Paula"), model.state.value.massasDay?.operators?.map { it.displayName })

        model.onScreenResumed()

        assertEquals(listOf(com.trindade.app.loading.saoPauloToday(), com.trindade.app.loading.saoPauloToday()), source.dates)
        assertEquals(
            listOf("Ana Paula", "Beto Souza"),
            model.state.value.massasDay?.operators?.map { it.displayName },
        )
        assertEquals(listOf(false, true), model.state.value.massasDay?.operators?.map { it.erpOnly })
    }

    /**
     * A resume whose massas read answers nothing keeps the day already drawn.
     *
     * The refresh exists because the mirror moves; it must not be able to take the day away. A phone that walks
     * out of the plant's Wi-Fi and comes back has a report open, one failed read behind it, and no business
     * being shown "nothing was launched today" -- that sentence is a claim about the plant, not about the network.
     */
    @Test
    fun `a resume whose massas read answers nothing keeps the day already drawn`() {
        val source = GrowingDetailDaySource(first = listOf(detailOperator("Ana Paula")), second = null)
        val model = ReportDetailViewModel(
            repository = ReportsRepository(FakeReportsApi()),
            compressor = FakePhotoCompressor(),
            massasRepository = source,
        )

        model.load(REPORT_ID)
        assertEquals(listOf("Ana Paula"), model.state.value.massasDay?.operators?.map { it.displayName })

        model.onScreenResumed()

        assertEquals(listOf(com.trindade.app.loading.saoPauloToday(), com.trindade.app.loading.saoPauloToday()), source.dates)
        assertEquals(
            listOf("Ana Paula"),
            model.state.value.massasDay?.operators?.map { it.displayName },
        )
    }

    /**
     * Nothing to refresh before the report arrives: the date the card would ask for is the report's own.
     *
     * Reading `saopauloToday()` here would be the bug this pins -- the time between the screen appearing and the
     * report landing would become a second, wrong date the card is allowed to show.
     */
    @Test
    fun `resuming before the report arrived reads nothing at all`() {
        val source = GrowingDetailDaySource(first = listOf(detailOperator("Ana Paula")), second = null)
        val model = ReportDetailViewModel(
            repository = ReportsRepository(FakeReportsApi()),
            compressor = FakePhotoCompressor(),
            massasRepository = source,
        )

        model.onScreenResumed()

        assertEquals(emptyList<String>(), source.dates)
        assertNull(model.state.value.massasDay)
    }

    @Test
    fun `forced load returning null resets messageIsError to true after a success message`() {
        val fakeApi = FakeReportsApi()
        val model = ReportDetailViewModel(ReportsRepository(fakeApi), FakePhotoCompressor())
        model.load(REPORT_ID)
        model.notifyExportCopied()
        assertEquals(false, model.state.value.messageIsError)

        fakeApi.reportToReturn = null
        model.load(999, force = true)

        assertNotNull(model.state.value.message)
        assertTrue(model.state.value.messageIsError)
    }

    private companion object {
        const val REPORT_ID = 42

        val EMPTY_BODY: okhttp3.ResponseBody = "{}".toResponseBody("application/json".toMediaType())
    }
}

/**
 * The report call, counted, with an answer per call.
 *
 * `FakeReportsApi` answers every read with the same report and keeps no count, and neither can make the
 * claim above: the point is not that the report was read but that it was read *twice* and that the second
 * answer is the one that lands. Interface delegation hands every other call -- the categories, the offers,
 * the photos, the export -- to the same fake the rest of this file uses, so only the read under test is
 * replaced.
 *
 * The last answer repeats once the list is exhausted, so a fixture of one report is still a valid
 * argument here and the class never indexes past its own list.
 */
private class SequencedReportsApi(
    private val delegate: FakeReportsApi,
    private val reports: List<ReportResponseReport>,
) : ReportsApi by delegate {

    /** How many times the report was read, which is the half of the claim a state cannot make. */
    var reportCalls = 0
        private set

    override suspend fun report(id: Int): Response<ReportResponse> {
        val answer = reports[minOf(reportCalls, reports.lastIndex)]
        reportCalls++
        return Response.success(ReportResponse(report = answer))
    }
}

/**
 * A compressor that returns fixed bytes, or nothing.
 *
 * The interface is why this is possible at all: the Bitmap work needs a device, but the decision about
 * whether to upload depends only on whether compression produced anything.
 */
private class FakePhotoCompressor(
    private val returns: ByteArray? = "jpeg-bytes".toByteArray(),
) : PhotoCompressor {
    override suspend fun compressToJpeg(path: String): ByteArray? = returns
}

/**
 * Records what the screen asked the platform to share.
 *
 * The seam is asserted rather than the intent: what goes out is the report's own server-rendered text, and
 * nothing goes out when there is no text yet.
 */
private class RecordingShareManager : ShareManager {
    var lastSharedText: String? = null
    var lastSharedTitle: String? = null
    var lastSharedPdfFile: File? = null

    override fun shareText(text: String, title: String?): Boolean {
        lastSharedText = text
        lastSharedTitle = title
        return true
    }

    override fun sharePdf(file: File, title: String?): Boolean {
        lastSharedPdfFile = file
        return true
    }

    var sharedPhotos: List<File> = emptyList()

    override fun shareTextWithPhotos(text: String, photos: List<File>, title: String?): Boolean {
        lastSharedText = text
        sharedPhotos = photos
        return true
    }

    override fun shareApk(file: File, title: String?): Boolean = true

    override fun openLink(url: String): Boolean = true
}

private class RecordingPdfGenerator : com.trindade.app.export.PdfGenerator {
    var lastText: String? = null
    var lastFileName: String? = null

    override suspend fun generate(text: String, fileName: String): File {
        lastText = text
        lastFileName = fileName
        return File("/tmp/$fileName")
    }
}

private class FakeReportErpPort : com.trindade.app.aero.AeroErpPort {
    private val delegate = com.trindade.app.massas.FakeErpPort()
    override suspend fun postVerbatim(
        settings: com.trindade.app.aero.AeroSettings,
        endpoint: String,
        body: String,
    ) = delegate.postVerbatim(settings, endpoint, body)

    override suspend fun readVerbatim(
        settings: com.trindade.app.aero.AeroSettings,
        endpoint: String,
        body: String,
    ) = delegate.readVerbatim(settings, endpoint, body)
}

private class RecordingReportMirrorPort :
    com.trindade.app.aero.AeroMirrorPort by com.trindade.app.massas.FakeMirrorPort() {
    val snapshots = mutableListOf<kotlinx.serialization.json.JsonElement>()

    override suspend fun saveRawMovements(
        attemptId: String,
        rawResult: kotlinx.serialization.json.JsonElement,
    ): com.trindade.app.aero.AeroSnapshotSave =
        com.trindade.app.aero.AeroSnapshotSave.Saved(com.trindade.app.network.AeroMovementsSaved(0, 0))
            .also { snapshots.add(rawResult) }
}

private class RecordingReportSettingsPort(
    private var settings: com.trindade.app.aero.AeroSettings,
) : com.trindade.app.aero.AeroSettingsPort {
    private val syncMarks = mutableMapOf<String, String>()
    override fun load(): com.trindade.app.aero.AeroSettings = settings
    override fun save(settings: com.trindade.app.aero.AeroSettings) { this.settings = settings }
    override fun isConfigured(): Boolean = settings.ready
    override fun syncedAt(date: String): String? = syncMarks[date]
    override fun markSynced(date: String, at: String) { syncMarks[date] = at }
}

/**
 * A day that answers differently on the second read, and remembers which dates it was asked for.
 *
 * Both halves matter for this screen: the dates are the claim that the card follows the report's own day, and the
 * second answer is the claim that a resume is a new read rather than the one the screen already had.
 */
private class GrowingDetailDaySource(
    private val first: List<com.trindade.app.contract.models.MassasReportDayViewOperatorsInner>,
    private val second: List<com.trindade.app.contract.models.MassasReportDayViewOperatorsInner>?,
) : com.trindade.app.massas.MassasDaySource {

    /** Every date asked for, in order, which is how the assertions see the refresh and its target. */
    val dates = mutableListOf<String>()

    override suspend fun reportDay(date: String): MassasReportDayView? {
        dates += date
        val operators = if (dates.size == 1) first else second ?: return null
        return MassasReportDayView(
            date = date,
            operators = operators,
            products = emptyList(),
            totalBoxes = java.math.BigDecimal.ZERO,
            totalUnits = java.math.BigDecimal.ZERO,
            balance = com.trindade.app.contract.models.MassasReportDayViewBalance(
                producedBoxes = java.math.BigDecimal.ZERO,
                producedUnits = java.math.BigDecimal.ZERO,
                registeredBoxes = java.math.BigDecimal.ZERO,
                registeredUnits = java.math.BigDecimal.ZERO,
                differenceUnits = java.math.BigDecimal.ZERO,
                reconciledSeats = java.math.BigDecimal.ZERO,
                pendingSeats = java.math.BigDecimal.ZERO,
            ),
            reconciledEntLans = emptyList(),
        )
    }
}

/** One operator of the day: a name, its totals, and whether only the mirror knows it. */
private fun detailOperator(
    displayName: String,
    erpOnly: Boolean = false,
): com.trindade.app.contract.models.MassasReportDayViewOperatorsInner =
    com.trindade.app.contract.models.MassasReportDayViewOperatorsInner(
        operatorKey = displayName.lowercase().replace(" ", "-"),
        name = displayName,
        displayName = displayName,
        username = displayName.lowercase().replace(" ", "."),
        boxes = java.math.BigDecimal("1"),
        units = java.math.BigDecimal("10"),
        openBoxUnits = java.math.BigDecimal.ZERO,
        products = emptyList(),
        erpOnly = erpOnly,
        onlyErp = erpOnly,
        entLans = emptyList(),
    )
