package com.trindade.app.salida

import com.trindade.app.ui.SAO_PAULO_ZONE
import java.io.File
import java.time.Instant
import java.time.LocalDate

/** Días que se guarda una captura de la baja. Lo más viejo se poda; lo de hoy, nunca. */
internal const val SALIDA_CAPTURE_RETENTION_DAYS = 7

/**
 * El prefijo de las capturas de la baja: el nombre lleva el día de planta del movimiento.
 *
 * Es lo único que sobrevive al cierre de la app -- no hay base local que ligue el archivo a su movimiento --, así
 * que la poda tiene que poder leer el día del nombre para no depender del reloj del teléfono.
 */
private const val SALIDA_CAPTURE_PREFIX = "salida-"

/** La carpeta de capturas dentro de la caché, la misma que `file_paths.xml` expone al FileProvider. */
private const val SALIDA_CAPTURE_DIRECTORY = "captures"

/**
 * Una captura de `cacheDir/captures`, con las dos fechas que deciden si se puede borrar.
 *
 * [lastModified] es el día de planta del archivo -- el reloj del teléfono, leído en São Paulo -- y [movementDate]
 * el día del movimiento que la pidió, cuando el nombre lo dice.
 */
internal data class SalidaCachedCapture(
    val name: String,
    val lastModified: LocalDate,
    val movementDate: LocalDate?,
)

/** El nombre de una captura: `salida-<día de planta>-<marca>.jpg`. */
internal fun salidaCaptureName(movementDay: LocalDate, stamp: Long): String =
    "$SALIDA_CAPTURE_PREFIX$movementDay-$stamp.jpg"

/** El día de planta que lleva el nombre, o `null` cuando el nombre no lo dice -- una captura de otra pantalla. */
internal fun salidaCaptureMovementDate(name: String): LocalDate? {
    if (!name.startsWith(SALIDA_CAPTURE_PREFIX)) return null
    val rest = name.removePrefix(SALIDA_CAPTURE_PREFIX)
    if (rest.length < 11 || rest[10] != '-') return null
    return runCatching { LocalDate.parse(rest.substring(0, 10)) }.getOrNull()
}

/**
 * Qué capturas se pueden borrar: las de un movimiento anterior al corte, y nunca las de hoy.
 *
 * Manda el día del movimiento cuando se conoce; el del archivo es sólo el respaldo de lo que no lo lleva en el
 * nombre. Una retención que no es un número positivo no borra nada: ante la duda, no se destruye.
 */
internal fun salidaCapturesToPrune(
    captures: List<SalidaCachedCapture>,
    today: LocalDate,
    days: Int = SALIDA_CAPTURE_RETENTION_DAYS,
): List<SalidaCachedCapture> {
    if (days <= 0) return emptyList()
    val cutoff = today.minusDays(days.toLong())
    return captures.filter { capture ->
        // Una foto de un movimiento de hoy no se toca, aunque el archivo tenga otra fecha.
        if (capture.movementDate == today) return@filter false
        (capture.movementDate ?: capture.lastModified).isBefore(cutoff)
    }
}

/** La carpeta de capturas dentro de la caché del teléfono. */
internal fun salidaCapturesDirectory(cacheDir: File): File = File(cacheDir, SALIDA_CAPTURE_DIRECTORY)

/** El archivo donde la cámara escribe la captura de un movimiento de [movementDay]. */
internal fun salidaCaptureFile(
    cacheDir: File,
    movementDay: LocalDate,
    stamp: Long = System.currentTimeMillis(),
): File {
    val directory = salidaCapturesDirectory(cacheDir).apply { mkdirs() }
    return File(directory, salidaCaptureName(movementDay, stamp))
}

/** Lo que hay en la carpeta de capturas, con la fecha del archivo leída en la zona de la planta. */
internal fun salidaCachedCaptures(directory: File): List<SalidaCachedCapture> =
    directory.listFiles().orEmpty()
        .filter { it.isFile }
        .map { file ->
            SalidaCachedCapture(
                name = file.name,
                lastModified = Instant.ofEpochMilli(file.lastModified()).atZone(SAO_PAULO_ZONE).toLocalDate(),
                movementDate = salidaCaptureMovementDate(file.name),
            )
        }

/**
 * Borra las capturas que la regla propone y devuelve los nombres que ya no están.
 *
 * Un archivo que no se deja borrar -- otro proceso lo tiene abierto -- se queda y se informa: la poda es higiene
 * de la caché, no un trabajo que deba tumbar la pantalla.
 */
internal fun salidaPruneCaptures(
    directory: File,
    today: LocalDate,
    days: Int = SALIDA_CAPTURE_RETENTION_DAYS,
): List<String> = salidaCapturesToPrune(salidaCachedCaptures(directory), today, days)
    .mapNotNull { capture -> capture.name.takeIf { File(directory, it).deleteSafely() } }

private fun File.deleteSafely(): Boolean = runCatching { delete() }.getOrDefault(false)
