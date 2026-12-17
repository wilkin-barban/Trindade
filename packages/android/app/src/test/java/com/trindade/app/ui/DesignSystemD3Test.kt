package com.trindade.app.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import com.trindade.app.ui.theme.BrandBackground
import com.trindade.app.ui.theme.BrandOutline
import com.trindade.app.ui.theme.BrandOutlineVariant
import com.trindade.app.ui.theme.BrandSurfaceContainer
import com.trindade.app.ui.theme.HelpAmber
import com.trindade.app.ui.theme.TrindadeTypography
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Fase D3 (sistema visual Android): los tokens y las reglas que la auditoría de diseño pidió,
 * comprobados y no confiados -- contraste del ámbar de Ayuda y de los bordes, piso de
 * microtexto, un solo sistema de diálogos/mensajes, radios solo en el tema, fechas sin ISO
 * cruda y Estoque fuera de la ayuda operativa.
 *
 * Como `M3TokenHygieneTest`, parte es escaneo de fuentes: lo que se protege es una propiedad
 * del código (que ninguna pantalla reintroduzca su propio diálogo, radio o Toast), no un
 * frame renderizado.
 */
class DesignSystemD3Test {

    @Test
    fun `help amber meets AA on the app surfaces`() {
        assertTrue(
            "HelpAmber sobre BrandBackground: ${contrast(HelpAmber, BrandBackground)}",
            contrast(HelpAmber, BrandBackground) >= 4.5,
        )
        assertTrue(
            "HelpAmber sobre surfaceContainer: ${contrast(HelpAmber, BrandSurfaceContainer)}",
            contrast(HelpAmber, BrandSurfaceContainer) >= 4.5,
        )
    }

    @Test
    fun `borders are visible against the background`() {
        assertTrue(
            "outlineVariant sobre BrandBackground: ${contrast(BrandOutlineVariant, BrandBackground)}",
            contrast(BrandOutlineVariant, BrandBackground) >= 3.0,
        )
        assertTrue(
            "outline sobre BrandBackground: ${contrast(BrandOutline, BrandBackground)}",
            contrast(BrandOutline, BrandBackground) >= 3.0,
        )
    }

    @Test
    fun `no typography style goes below the 12sp microtext floor`() {
        val styles = listOf(
            TrindadeTypography.bodySmall,
            TrindadeTypography.labelMedium,
            TrindadeTypography.labelSmall,
        )
        styles.forEach { style ->
            assertTrue("fontSize ${style.fontSize} bajo el piso", style.fontSize >= 12.sp)
        }
    }

    @Test
    fun `no hardcoded font size below the floor and no Toast or Snackbar anywhere`() {
        val offenders = mainSources().flatMap { (relative, text) ->
            val small = SMALL_FONT.findAll(text)
                .filter { it.groupValues[1].toDouble() < 12.0 }
                .map { "$relative: fontSize = ${it.groupValues[1]}.sp" }
            val transient = TRANSIENT_MESSAGE.findAll(text).map { "$relative: ${it.value}" }
            small + transient
        }
        assertTrue("Microtexto/transitorios fuera del sistema:\n" + offenders.joinToString("\n"), offenders.isEmpty())
    }

    @Test
    fun `every message dialog goes through AppAlertDialog`() {
        val offenders = mainSources()
            .filter { (relative, _) -> !relative.endsWith("ui/components/AppDialog.kt") }
            .filter { (_, text) -> DIRECT_ALERT_DIALOG.containsMatchIn(text) }
            .map { (relative, _) -> relative }
        assertTrue("AlertDialog directo fuera de AppDialog.kt: $offenders", offenders.isEmpty())
    }

    @Test
    fun `corner radii live only in the theme`() {
        val offenders = mainSources()
            .filter { (relative, _) -> !relative.endsWith("ui/theme/Theme.kt") }
            .filter { (_, text) -> text.contains("RoundedCornerShape(") }
            .map { (relative, _) -> relative }
        assertTrue("RoundedCornerShape literal fuera del tema: $offenders", offenders.isEmpty())
    }

    @Test
    fun `plant dates are never drawn as raw ISO`() {
        val byName = mainSources().toMap()
        assertTrue(byName.getValue("dashboard/DashboardScreen.kt").contains("displayDate(summary.activeScheduleDate)"))
        assertTrue(byName.getValue("loading/LoadingScreen.kt").contains("displayDate(state.date)"))
        assertTrue(byName.getValue("reports/ReportDetailScreen.kt").contains("displayDate(report.reportDate)"))
    }

    @Test
    fun `dashboard help does not list Estoque as an operational module`() {
        val dashboard = mainSources().toMap().getValue("dashboard/DashboardScreen.kt")
        assertTrue("La ayuda hardcodeada del dashboard cita Estoque", !dashboard.contains("Massas, Estoque"))
        listOf("values/strings.xml", "values-es/strings.xml").forEach { relative ->
            val strings = File(resRoot(), relative).readText()
            listOf("help_dashboard_desc", "help_dashboard_section1_desc").forEach { key ->
                val line = strings.lineSequence().first { it.contains("name=\"$key\"") }
                assertTrue(
                    "$relative $key cita Estoque/Stock como operativo: $line",
                    !line.contains("estoque", ignoreCase = true) && !line.contains("stock", ignoreCase = true),
                )
            }
        }
    }

    private fun contrast(foreground: Color, background: Color): Double {
        fun luminance(color: Color): Double {
            fun channel(value: Float): Double {
                val v = value.toDouble()
                return if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
            }
            return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)
        }
        val lighter = max(luminance(foreground), luminance(background))
        val darker = min(luminance(foreground), luminance(background))
        return (lighter + 0.05) / (darker + 0.05)
    }

    private fun mainSources(): List<Pair<String, String>> {
        val sourceRoot = findUpwards("src/main/java/com/trindade/app")
        return sourceRoot.walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .map { it.relativeTo(sourceRoot).path.replace('\\', '/') to it.readText() }
            .toList()
    }

    private fun resRoot(): File = findUpwards("src/main/res")

    private fun findUpwards(relative: String): File {
        var directory: File? = File(System.getProperty("user.dir") ?: ".")
        while (directory != null) {
            val candidate = File(directory, relative)
            if (candidate.isDirectory) return candidate
            directory = directory.parentFile
        }
        error("Could not find $relative from ${System.getProperty("user.dir")}")
    }

    private companion object {
        val SMALL_FONT = Regex("""fontSize\s*=\s*(\d+(?:\.\d+)?)\.sp""")
        // Uso real, no la palabra en un comentario que explica la regla.
        val TRANSIENT_MESSAGE = Regex("""\b(Toast\.makeText|Snackbar|SnackbarHost)\s*\(""")
        val DIRECT_ALERT_DIALOG = Regex("""(?<!Basic)(?<!App)AlertDialog\(""")
    }
}
