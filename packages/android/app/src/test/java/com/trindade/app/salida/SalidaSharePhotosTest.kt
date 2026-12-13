package com.trindade.app.salida

import com.trindade.app.export.ShareManager
import com.trindade.app.reports.ReportPhotoFiles
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Compartir una baja con fotos: las tres respuestas posibles.
 *
 * Cuando la baja tiene fotos, el mensaje las lleva. Si una no llega, el operario no puede recibir un texto que dice
 * «va con fotos» sin ellas, ni abrir WhatsApp con un mensaje incompleto: se le dice que no se compartió y se le deja
 * reintentar. Sin fotos, en cambio, no hay nada que esperar y el texto sale solo.
 *
 * Lo que se mide es qué se abrió: la hoja con archivos, la hoja sin archivos, el enlace, o nada.
 */
class SalidaSharePhotosTest {
    @Test
    fun `a photo that does not arrive opens nothing instead of sending the text alone`() = runBlocking {
        val share = RecordingShare()
        val photos = FakePhotoFiles(arrived = listOf(file("a.jpg")))

        shareSalidaWithPhotosCandidates(
            text = "REPORTE DE SALIDA",
            candidates = listOf(listOf("https://trindade/a.jpg"), listOf("https://trindade/b.jpg")),
            shareManager = share,
            photoFiles = photos,
        )

        assertEquals("no se abre la hoja con el texto solo", 0, share.textCalls)
        assertEquals("no se abre la hoja con archivos incompletos", 0, share.photosCalls)
        assertEquals("no se abre el enlace de WhatsApp", 0, share.linkCalls)
    }

    @Test
    fun `when every photo arrives the sheet opens with all of them`() = runBlocking {
        val share = RecordingShare()
        val photos = FakePhotoFiles(arrived = listOf(file("a.jpg"), file("b.jpg")))

        shareSalidaWithPhotosCandidates(
            text = "REPORTE DE SALIDA",
            candidates = listOf(listOf("https://trindade/a.jpg"), listOf("https://trindade/b.jpg")),
            shareManager = share,
            photoFiles = photos,
        )

        assertEquals("la hoja recibió los archivos", 1, share.photosCalls)
        assertEquals("con archivos no se manda el texto solo", 0, share.textCalls)
        assertEquals("las dos fotos viajaron", 2, share.lastPhotos)
    }

    @Test
    fun `photos that were never expected are not a failure of this helper`() = runBlocking {
        val share = RecordingShare()
        val photos = FakePhotoFiles(arrived = emptyList())

        shareSalidaWithPhotosCandidates(
            text = "REPORTE DE SALIDA",
            candidates = emptyList(),
            shareManager = share,
            photoFiles = photos,
            fallbackLink = "https://wa.me/5511999999999",
        )

        // La ausencia de fotos la decide quien llama (manda el texto solo antes de entrar acá); este helper no
        // inventa evidencia ni abre nada por su cuenta.
        assertEquals("el texto solo lo abre el llamador, no este helper", 0, share.textCalls)
        assertEquals("no se abren archivos que nadie esperaba", 0, share.photosCalls)
        assertEquals("tampoco se abre el enlace", 0, share.linkCalls)
    }

    @Test
    fun `a photo with no usable url was still expected and its absence is a failure`() = runBlocking {
        val share = RecordingShare()
        val photos = FakePhotoFiles(arrived = listOf(file("a.jpg")))

        shareSalidaWithPhotosCandidates(
            text = "REPORTE DE SALIDA",
            candidates = listOf(emptyList(), listOf("https://trindade/a.jpg")),
            shareManager = share,
            photoFiles = photos,
            // La baja tiene dos fotos; una no trae URL utilizable. Se esperaban las dos.
            expectedPhotos = 2,
        )

        assertEquals(0, share.textCalls)
        assertEquals("una foto sin URL no se descarta como si nunca hubiera existido", 0, share.photosCalls)
        assertEquals(0, share.linkCalls)
    }

    private fun file(name: String): File = File.createTempFile("salida-photo-", "-$name").apply { deleteOnExit() }

    /** La hoja del sistema, reducida a lo que se abrió. */
    private class RecordingShare : ShareManager {
        var textCalls = 0
        var photosCalls = 0
        var linkCalls = 0
        var lastPhotos = 0

        override fun shareText(text: String, title: String?): Boolean {
            textCalls++
            return true
        }

        override fun shareTextWithPhotos(text: String, photos: List<File>, title: String?): Boolean {
            photosCalls++
            lastPhotos = photos.size
            return true
        }

        override fun openLink(url: String): Boolean {
            linkCalls++
            return true
        }

        override fun sharePdf(file: File, title: String?): Boolean = true

        override fun shareApk(file: File, title: String?): Boolean = true
    }

    /** El descargador: llegan las que el caso decide, las demás se pierden como en la red de planta. */
    private class FakePhotoFiles(private val arrived: List<File>) : ReportPhotoFiles {
        override suspend fun download(urls: List<String>): List<File> = arrived
    }
}
