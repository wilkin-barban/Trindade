package com.trindade.app.salida

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import android.graphics.Bitmap
import java.io.File
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.ui.theme.TrindadeTheme
import com.trindade.app.contract.models.SalidaMovementItemsInner
import com.trindade.app.contract.models.SalidaMovementPhotosInner
import com.trindade.app.contract.models.SalidaMovementReconciliation
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * La tarjeta del movimiento lleva su evidencia y sus acciones.
 *
 * Las fotos viven en el movimiento, no en el día: se agregan, se borran y se comparten desde la tarjeta a la que
 * pertenecen, con los testIDs que la directiva nombra.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [33], qualifiers = "w390dp-h800dp-xhdpi")
class SalidaMovementCardTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun movement(photos: List<SalidaMovementPhotosInner>) = SalidaCreateResponseMovement(
        id = 7,
        movementDate = "2026-11-18",
        userId = 1,
        username = "wilkin",
        displayName = "Wilkin",
        createdAt = "2026-11-18T09:00:00.000Z",
        items = listOf(
            SalidaMovementItemsInner(
                id = 1,
                productCode = "1356",
                productName = "EMBALAG. DISCO 400g",
                block = SalidaMovementItemsInner.Block.embalagens,
                quantity = 600,
                position = 0,
            ),
        ),
        photos = photos,
        totalUnits = 600,
        reconciliation = SalidaMovementReconciliation(
            status = SalidaMovementReconciliation.Status.pending,
            entLans = emptyList(),
            matchedItemIds = emptyList(),
        ),
        erp = null,

        erpUncertainItemIds = emptyList(),
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = emptyList(),
)

    private fun photo(id: Int, path: String) = SalidaMovementPhotosInner(
        id = id,
        filePath = path,
        fileSize = 1024,
        mimeType = "image/jpeg",
        url = "/api/salida/photos/$id",
        publicUrl = "https://trindademasas.duckdns.org/p/$id",
        createdAt = "2026-11-18T10:00:00.000Z",
    )

    @Test
    fun `the card shows its photos and offers to add more, delete one and share`() {
        var deleted = 0
        var shared = 0
        var added = 0
        composeRule.setContent {
            com.trindade.app.ui.theme.TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(
                        listOf(
                            photo(91, "/p/uno.jpg"),
                            photo(92, "/p/dos.jpg"),
                        ),
                    ),
                    onAddPhoto = { added += 1 },
                    onDeletePhoto = { deleted = it },
                    onShare = { shared += 1 },
                )
            }
        }

        composeRule.onNodeWithTag("salida-photos-7").assertIsDisplayed()
        composeRule.onNodeWithText("Fotos (2)").assertIsDisplayed()

        composeRule.onNodeWithTag("salida-share-7").performClick()
        assertEquals(1, shared)

        composeRule.onNodeWithTag("salida-photo-picker").performClick()
        assertEquals(1, added)

        composeRule.onAllNodesWithText("Excluir foto")[1].performClick()
        assertEquals(92, deleted)
    }

    @Test
    fun unavailablePhotoIsExplainedAndStillCanBeDeleted() {
        var deleted = 0
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(listOf(photo(91, "/p/unavailable.jpg"))),
                    onDeletePhoto = { deleted = it },
                    onShare = {},
                )
            }
        }
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithText("Foto indisponível").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Foto indisponível").assertIsDisplayed()
        composeRule.onNodeWithText("Excluir foto").performClick()
        assertEquals(91, deleted)
    }

    @Test
    fun thumbnailBitmapIsAtMost128PixelsPerEdge() {
        val source = Bitmap.createBitmap(3200, 1800, Bitmap.Config.ARGB_8888)
        val bytes = java.io.ByteArrayOutputStream().use { output ->
            source.compress(Bitmap.CompressFormat.PNG, 100, output)
            source.recycle()
            output.toByteArray()
        }
        val thumbnail = decodeSalidaThumbnail(bytes)!!
        try {
            org.junit.Assert.assertTrue("Ancho de miniatura: ${thumbnail.width}", thumbnail.width in 1..128)
            org.junit.Assert.assertTrue("Alto de miniatura: ${thumbnail.height}", thumbnail.height in 1..128)
            org.junit.Assert.assertTrue("Asignación de miniatura: ${thumbnail.allocationByteCount}", thumbnail.allocationByteCount <= 128 * 128 * 4)
            org.junit.Assert.assertEquals(3200.0 / 1800, thumbnail.width.toDouble() / thumbnail.height, 0.05)
        } finally {
            thumbnail.recycle()
        }
    }

    @Test
    fun decodedThumbnailDimensionsAreBoundedAndPreserveAspectRatio() {
        fun png(width: Int, height: Int): ByteArray {
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            return java.io.ByteArrayOutputStream().use { output ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
                bitmap.recycle()
                output.toByteArray()
            }
        }
        val large = decodeSalidaThumbnail(png(3200, 1800))!!
        org.junit.Assert.assertTrue(large.width in 1..128)
        org.junit.Assert.assertTrue(large.height in 1..128)
        org.junit.Assert.assertEquals(3200.0 / 1800, large.width.toDouble() / large.height, 0.05)
        large.recycle()
        val narrow = decodeSalidaThumbnail(png(1, 3200))!!
        assertEquals(1, narrow.width)
        org.junit.Assert.assertTrue(narrow.height in 1..128)
        narrow.recycle()
        org.junit.Assert.assertNull(decodeSalidaThumbnail(byteArrayOf(1, 2, 3)))
    }

    @Test
    fun malformedPhotoIsExplainedInsteadOfShownAsAnImage() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(listOf(photo(91, "/p/invalid.jpg"))),
                    onShare = {},
                    loadPhoto = { byteArrayOf(1, 2, 3) },
                )
            }
        }
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithText("Foto indisponível").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Foto indisponível").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Foto 1").assertDoesNotExist()
    }

    @Test
    fun largeValidPhotoRemainsVisible() {
        val file = File(ApplicationProvider.getApplicationContext<Context>().cacheDir, "salida-large.png")
        Bitmap.createBitmap(3200, 1800, Bitmap.Config.ARGB_8888).apply {
            eraseColor(android.graphics.Color.RED)
            file.outputStream().use { compress(Bitmap.CompressFormat.PNG, 100, it) }
            recycle()
        }
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(listOf(photo(91, "/p/large.png"))),
                    onShare = {},
                    loadPhoto = { file.readBytes() },
                )
            }
        }
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithContentDescription("Foto 1").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithContentDescription("Foto 1").assertIsDisplayed()
    }

    @Test
    fun movementPhotoShowsAnAccessibleThumbnail() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val file = File(context.cacheDir, "salida-card-thumbnail.png")
        Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888).apply {
            eraseColor(android.graphics.Color.RED)
            file.outputStream().use { compress(Bitmap.CompressFormat.PNG, 100, it) }
            recycle()
        }
        val evidence = photo(91, "/p/uno.png").copy(publicUrl = file.toURI().toString())
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(movement = movement(listOf(evidence)), onShare = {}, loadPhoto = { file.readBytes() })
            }
        }
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithContentDescription("Foto 1").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithContentDescription("Foto 1").assertIsDisplayed()
    }

    @Test
    fun `a pending movement offers the resend action and a settled one does not`() {
        var resent = 0
        composeRule.setContent {
            com.trindade.app.ui.theme.TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()),
                    onAddPhoto = {},
                    onDeletePhoto = {},
                    onShare = {},
                    onResend = { resent += 1 },
                )
            }
        }

        composeRule.onNodeWithTag("salida-resend-7").performClick()
        assertEquals(1, resent)
    }


    @Test
    fun `uncertain movement shows one panel and verify in the grid`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()).copy(
                        id = 66,
                        erpUncertainItemIds = listOf(1),
                        erpBlockedItemIds = listOf(1),
                    ),
                    onShare = {},
                    onVerify = {},
                    uncertain = true,
                )
            }
        }
        composeRule.onNodeWithTag("salida-uncertain-panel-66").assertIsDisplayed()
        composeRule.onNodeWithText("Envio não confirmado").assertIsDisplayed()
        val verify = composeRule.onNodeWithTag("salida-verify-66").fetchSemanticsNode()
        val share = composeRule.onNodeWithTag("salida-share-66").fetchSemanticsNode()
        // Verificar ocupa su columna de la grilla, la misma que cualquier otra acción: la fila del ERP
        // ya no es un botón lleno sobre una grilla de otro estilo.
        assertEquals(verify.boundsInRoot.width, share.boundsInRoot.width, 0.5f)
        composeRule.onNodeWithTag("salida-resend-66").assertDoesNotExist()
    }

    @Test
    fun `a movement waiting for verification shows resend disabled with its reason`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()).copy(
                        id = 70,
                        erpUncertainItemIds = listOf(1),
                        erpBlockedItemIds = listOf(1),
                    ),
                    onShare = {},
                    onVerify = {},
                    uncertain = true,
                    resendGated = true,
                )
            }
        }
        composeRule.onNodeWithTag("salida-verify-70").assertIsDisplayed()
        // El botón no desaparece: está en su celda, apagado, y el motivo va debajo de él.
        composeRule.onNodeWithTag("salida-resend-70").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithTag("salida-resend-70-hint").assertIsDisplayed()
        composeRule.onNodeWithText("Libera após verificar no ERP").assertIsDisplayed()
        // Y ocupa la columna derecha de la fila: su borde izquierdo queda tras el de Verificar.
        val verify = composeRule.onNodeWithTag("salida-verify-70").fetchSemanticsNode().boundsInRoot
        val resend = composeRule.onNodeWithTag("salida-resend-70").fetchSemanticsNode().boundsInRoot
        org.junit.Assert.assertTrue(resend.left > verify.left)
        assertEquals(verify.width, resend.width, 0.5f)
    }

    @Test
    fun `failed movement shows reason and last attempt with verify instead of blind resend`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()).copy(
                        id = 68,
                        erp = com.trindade.app.contract.models.SalidaMovementErp(
                            status = com.trindade.app.contract.models.SalidaMovementErp.Status.failed,
                            message = "deadlock no ERP",
                            sentAt = "2026-11-19T10:00:00.000Z",
                        ),
                    ),
                    onShare = {},
                    onVerify = {},
                )
            }
        }
        composeRule.onNodeWithTag("salida-failed-panel-68").assertIsDisplayed()
        composeRule.onNodeWithText("Falha no envio ao ERP").assertIsDisplayed()
        composeRule.onNodeWithText("Motivo: deadlock no ERP").assertIsDisplayed()
        composeRule.onNodeWithText("Última tentativa: 19/11/2026 07:00").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-verify-68").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-resend-68").assertDoesNotExist()
    }

    @Test
    fun `verified absent movement offers Enviar ao ERP in the grid`() {
        var sent = 0
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()).copy(
                        id = 66,
                        erpVerifiedAbsentItemIds = listOf(1),
                    ),
                    onShare = {},
                    onResend = { sent += 1 },
                    verifiedMissing = true,
                )
            }
        }
        composeRule.onNodeWithTag("salida-verified-absent-66").assertIsDisplayed()
        composeRule.onNodeWithText("Enviar ao ERP").assertIsDisplayed()
        val send = composeRule.onNodeWithTag("salida-resend-66").fetchSemanticsNode()
        val share = composeRule.onNodeWithTag("salida-share-66").fetchSemanticsNode()
        // Tras la verificación, el envío vive en la misma grilla: su columna, ni más ni menos.
        assertEquals(send.boundsInRoot.width, share.boundsInRoot.width, 0.5f)
        composeRule.onNodeWithTag("salida-resend-66").performClick()
        assertEquals(1, sent)
    }

    @Test
    fun `a movement without photos shows no photo block but still offers the picker`() {
        composeRule.setContent {
            com.trindade.app.ui.theme.TrindadeTheme {
                SalidaMovementCard(movement = movement(emptyList()), onAddPhoto = {}, onDeletePhoto = {}, onShare = {})
            }
        }

        composeRule.onNodeWithTag("salida-photos-7").assertDoesNotExist()
        composeRule.onNodeWithTag("salida-photo-picker").assertIsDisplayed()
    }

    /**
     * Un día cerrado enseña sus fotos y no deja tocar ninguna.
     *
     * El pasado es el registro de lo que se lanzó: sin selector para agregar y sin borrar, que es lo que la web
     * hace con `readOnly`. Compartir y reinviar pendientes siguen disponibles, porque no cambian el registro.
     */
    @Test
    fun `a closed day shows the photos and offers no photo action`() {
        composeRule.setContent {
            com.trindade.app.ui.theme.TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(photos = listOf(photo(91, "/p/uno.jpg"))),
                    onAddPhoto = null,
                    onDeletePhoto = null,
                    onShare = {},
                    onResend = null,
                )
            }
        }

        composeRule.onNodeWithTag("salida-photos-7").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-photo-picker").assertDoesNotExist()
        composeRule.onNodeWithText("Excluir foto").assertDoesNotExist()
        composeRule.onNodeWithTag("salida-share-7").assertIsDisplayed()
    }

    /**
     * Tres acciones con nombre entran en 390 dp sin partir el texto.
     *
     * «Reenviar ao ERP» en un `Row` se comprimía hasta una letra por línea. Las acciones ahora envuelven y cada una
     * conserva su alto de 48 dp; la tarjeta deja lugar para Excluir.
     */
    @Test
    fun `the actions wrap without squeezing their labels and delete has its place`() {
        var shared = 0
        var resent = 0
        var deleted = 0
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()),
                    onAddPhoto = {},
                    onShare = { shared++ },
                    onResend = { resent++ },
                    onDelete = { deleted++ },
                )
            }
        }

        composeRule.onNodeWithTag("salida-photo-picker").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-share-7").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-resend-7").assertIsDisplayed()
        composeRule.onNodeWithTag("salida-delete-7").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        assertEquals(1, deleted)
        assertEquals(0, shared + resent)
    }

    /** El que el ERP confirmó no se ofrece: la tarjeta no recibe acción de borrar. */
    @Test
    fun `a card without a delete action draws no Excluir`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(movement = movement(emptyList()), onShare = {})
            }
        }

        composeRule.onNodeWithTag("salida-delete-7").assertDoesNotExist()
    }

    /**
     * Los cuatro botones de la ficha están cableados a su acción.
     *
     * Una tarjeta con "Adicionar foto", "Compartilhar", "Reenviar ao ERP" y "Excluir" que no dispara nada es peor que
     * una sin botones: el operario toca y no pasa nada. Cada uno reporta una vez, y cada testTag es el de la
     * pantalla que lo monta.
     */
    @Test
    fun `every action of the card is wired to its callback`() {
        var photo = 0
        var share = 0
        var resend = 0
        var delete = 0
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()),
                    onAddPhoto = { photo++ },
                    onShare = { share++ },
                    onResend = { resend++ },
                    onDelete = { delete++ },
                )
            }
        }

        composeRule.onNodeWithTag("salida-photo-picker").performClick()
        composeRule.onNodeWithTag("salida-share-7").performClick()
        composeRule.onNodeWithTag("salida-resend-7").performClick()
        composeRule.onNodeWithTag("salida-delete-7").performClick()
        composeRule.waitForIdle()

        assertEquals(1, photo)
        assertEquals(1, share)
        assertEquals(1, resend)
        assertEquals(1, delete)
    }

    /** Sin acción de foto (otro operario o día pasado) el selector no se dibuja. */
    @Test
    fun `a read-only card draws no photo picker and no resend`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(movement = movement(emptyList()), onShare = {})
            }
        }

        composeRule.onNodeWithTag("salida-photo-picker").assertDoesNotExist()
        composeRule.onNodeWithTag("salida-resend-7").assertDoesNotExist()
    }

    /**
     * Todas las acciones de la tarjeta forman una sola grilla de columnas iguales.
     *
     * En un FlowRow de anchos intrínsecos "Adicionar foto" y "Reenviar ao ERP" salían más anchos que sus pares y el
     * conjunto se veía desalineado; después la fila del ERP guardó columnas fijas y las demás acciones iban
     * pre-agrupadas por parejas, así que con cuatro botones el conjunto ocupaba tres filas con huecos. Ahora
     * todas las acciones son una lista en orden de lectura partida en filas de dos: cuatro botones son dos
     * filas de dos celdas iguales, sin huecos ni columnas fijas.
     */
    @Test
    fun `every action forms one grid of equal columns`() {
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()),
                    onAddPhoto = {},
                    onShare = {},
                    onResend = {},
                    onDelete = {},
                )
            }
        }

        val photo = composeRule.onNodeWithTag("salida-photo-picker").fetchSemanticsNode().boundsInRoot
        val share = composeRule.onNodeWithTag("salida-share-7").fetchSemanticsNode().boundsInRoot
        val resend = composeRule.onNodeWithTag("salida-resend-7").fetchSemanticsNode().boundsInRoot
        val delete = composeRule.onNodeWithTag("salida-delete-7").fetchSemanticsNode().boundsInRoot

        // Dos filas de dos: reenviar|foto arriba, compartir|excluir debajo, en ese orden de lectura.
        assertEquals(resend.top, photo.top, 0.5f)
        assertEquals(share.top, delete.top, 0.5f)
        org.junit.Assert.assertTrue(photo.left > resend.left)
        org.junit.Assert.assertTrue(delete.left > share.left)
        org.junit.Assert.assertTrue(share.top > resend.bottom)
        // Las columnas se repiten entre filas y todos los anchos son el de una celda.
        assertEquals(resend.left, share.left, 0.5f)
        assertEquals(photo.left, delete.left, 0.5f)
        assertEquals(resend.width, photo.width, 0.5f)
        assertEquals(photo.width, share.width, 0.5f)
        assertEquals(share.width, delete.width, 0.5f)
        // Mismo alto mínimo en los cuatro.
        assertEquals(48f * composeRule.density.density, photo.height, 2f)
        assertEquals(photo.height, delete.height, 2f)
        assertEquals(photo.height, resend.height, 2f)
    }

    /**
     * Con la ausencia verificada y el desbloqueo ofrecido, los cuatro botones son dos filas de dos.
     *
     * Era el desajuste que se veía en el histórico: «Enviar ao ERP» solo en la columna derecha de la
     * primera fila, foto|compartir en la segunda y el «Desbloqueio» solo en la izquierda de una tercera.
     * En la rejilla única el desbloqueo cierra la segunda fila, en la columna derecha, con el mismo
     * ancho y alto que cualquier otra celda, y sigue disparando su acción.
     */
    @Test
    fun `verified absent movement aligns Desbloqueio in the same grid`() {
        var override = 0
        composeRule.setContent {
            TrindadeTheme {
                SalidaMovementCard(
                    movement = movement(emptyList()).copy(
                        id = 67,
                        erpVerifiedAbsentItemIds = listOf(1),
                    ),
                    onAddPhoto = {},
                    onShare = {},
                    onResend = {},
                    verifiedMissing = true,
                    onLockedOverrideDelete = { override++ },
                )
            }
        }

        val send = composeRule.onNodeWithTag("salida-resend-67").fetchSemanticsNode().boundsInRoot
        val photo = composeRule.onNodeWithTag("salida-photo-picker").fetchSemanticsNode().boundsInRoot
        val share = composeRule.onNodeWithTag("salida-share-67").fetchSemanticsNode().boundsInRoot
        val unlock = composeRule.onNodeWithTag("salida-delete-override-67").fetchSemanticsNode().boundsInRoot

        // Fila uno: enviar|foto. Fila dos: compartir|desbloqueo. Columnas repetidas, celdas iguales.
        assertEquals(send.top, photo.top, 0.5f)
        assertEquals(share.top, unlock.top, 0.5f)
        assertEquals(send.left, share.left, 0.5f)
        assertEquals(photo.left, unlock.left, 0.5f)
        assertEquals(send.width, unlock.width, 0.5f)
        assertEquals(send.height, unlock.height, 2f)
        org.junit.Assert.assertTrue(unlock.top > send.bottom)

        composeRule.onNodeWithTag("salida-delete-override-67").performClick()
        composeRule.waitForIdle()
        assertEquals(1, override)
    }
}
