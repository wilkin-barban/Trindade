package com.trindade.app.salida

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * La poda de las capturas de la baja: lo viejo se borra, lo de un movimiento de hoy nunca.
 *
 * El criterio es una función pura a propósito: los cuatro casos que importan son de fecha, y así se prueban sin
 * Android, sin emulador y sin una cámara que llene la caché. Lo que se fija acá es que manda el día de planta del
 * movimiento, no el reloj del teléfono.
 */
class SalidaCaptureCacheTest {
    private val today = LocalDate.parse("2026-06-10")

    private fun capture(
        name: String,
        fileDay: LocalDate,
        movementDay: LocalDate? = null,
    ) = SalidaCachedCapture(name = name, lastModified = fileDay, movementDate = movementDay)

    @Test
    fun `a capture ten days old is proposed for deletion`() {
        val old = capture(
            name = "salida-2026-05-31-1750000000000.jpg",
            fileDay = today.minusDays(10),
            movementDay = today.minusDays(10),
        )

        assertEquals(listOf(old), salidaCapturesToPrune(listOf(old), today, days = 7))
    }

    @Test
    fun `a capture three days old is kept`() {
        val recent = capture(
            name = "salida-2026-06-07-1750000000000.jpg",
            fileDay = today.minusDays(3),
            movementDay = today.minusDays(3),
        )

        assertEquals(emptyList<SalidaCachedCapture>(), salidaCapturesToPrune(listOf(recent), today, days = 7))
    }

    @Test
    fun `a capture of today's movement is kept even when its file is twenty days old`() {
        // El reloj del teléfono quedó atrás -- o la foto se copió -- pero el movimiento es de hoy: no se toca.
        val todaysMovement = capture(
            name = "salida-2026-06-10-1750000000000.jpg",
            fileDay = today.minusDays(20),
            movementDay = today,
        )

        assertEquals(emptyList<SalidaCachedCapture>(), salidaCapturesToPrune(listOf(todaysMovement), today, days = 7))
    }

    @Test
    fun `a retention that is not a positive number prunes nothing`() {
        val month = capture(
            name = "salida-2026-05-11-1750000000000.jpg",
            fileDay = today.minusDays(30),
            movementDay = today.minusDays(30),
        )

        // Ante la duda, no se destruye: ni con cero ni con un negativo.
        assertEquals(emptyList<SalidaCachedCapture>(), salidaCapturesToPrune(listOf(month), today, days = 0))
        assertEquals(emptyList<SalidaCachedCapture>(), salidaCapturesToPrune(listOf(month), today, days = -3))
    }

    @Test
    fun `a capture exactly at the retention limit is kept`() {
        val limit = capture(
            name = "salida-2026-06-03-1750000000000.jpg",
            fileDay = today.minusDays(7),
            movementDay = today.minusDays(7),
        )

        // La regla es «más de N días», no «N días o más».
        assertEquals(emptyList<SalidaCachedCapture>(), salidaCapturesToPrune(listOf(limit), today, days = 7))
    }

    @Test
    fun `an old movement is pruned even when its file looks recent`() {
        val recopied = capture(
            name = "salida-2026-05-21-1750000000000.jpg",
            fileDay = today.minusDays(1),
            movementDay = today.minusDays(20),
        )

        assertEquals(listOf(recopied), salidaCapturesToPrune(listOf(recopied), today, days = 7))
    }

    @Test
    fun `a name without a plant day falls back to the file date`() {
        // Las capturas del Relatório -- `photo_...` -- comparten la carpeta y no llevan día en el nombre.
        val withoutDay = capture(name = "photo_1750000000000.jpg", fileDay = today.minusDays(10))
        assertNull(salidaCaptureMovementDate(withoutDay.name))

        assertEquals(listOf(withoutDay), salidaCapturesToPrune(listOf(withoutDay), today, days = 7))
    }

    @Test
    fun `the capture name carries the plant day of the movement`() {
        val name = salidaCaptureName(today, stamp = 1750000000000L)

        assertEquals("salida-2026-06-10-1750000000000.jpg", name)
        assertEquals(today, salidaCaptureMovementDate(name))
        assertNull(salidaCaptureMovementDate("salida-1750000000000-1.jpg"))
    }
}
