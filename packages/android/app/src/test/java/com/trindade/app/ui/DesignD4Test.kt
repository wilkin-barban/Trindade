package com.trindade.app.ui

import com.trindade.app.admin.humanizeAuditKey
import com.trindade.app.admin.summarizeAuditDetails
import com.trindade.app.contract.models.CategoriesResponseCategoriesInner
import com.trindade.app.contract.models.ReportCategoryTasksInner
import com.trindade.app.reports.ReportFormState
import com.trindade.app.reports.TemperatureSlot
import com.trindade.app.reports.missingTemperatureSections
import com.trindade.app.reports.reportProgress
import com.trindade.app.ui.components.matchesSearchQuery
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D4 (Android): mezcla pt/es/en, voseo, plurales, vacíos, búsqueda Admin, progreso del
 * Relatório y filtros sin acento. Lo visual se verifica en emulador cuando hay recursos;
 * aquí quedan fijadas las reglas puras que la pantalla dibuja.
 */
class DesignD4Test {

    @Test
    fun `admin search matches without accents or case`() {
        assertTrue(matchesSearchQuery("camara", "Câmara fria"))
        assertTrue(matchesSearchQuery("HIGIENE", "Higiene e organização"))
        assertTrue(matchesSearchQuery("materia", "Matéria-Prima"))
        assertTrue(matchesSearchQuery("", "lo que sea"))
        assertTrue(matchesSearchQuery("  ", null))
        assertFalse(matchesSearchQuery("bobina", "Embalagens", null))
    }

    @Test
    fun `audit detail keys are translated or humanized, never raw`() {
        val labels = mapOf("scheduleDate" to "Fecha de cargamento", "timeSlot" to "Horario")
        val summary = summarizeAuditDetails(
            """{"scheduleDate":"2026-12-17","timeSlot":"04:00"}""",
        ) { key -> labels[key] ?: humanizeAuditKey(key) }
        assertEquals("Fecha de cargamento: 2026-12-17, Horario: 04:00", summary)
        assertEquals("Some unknown key", humanizeAuditKey("someUnknownKey"))
        assertEquals("Another key", humanizeAuditKey("another_key"))
    }

    private fun task(id: Int, type: ReportCategoryTasksInner.TaskType) = ReportCategoryTasksInner(
        id = id,
        categoryId = 1,
        namePt = "Tarefa $id",
        nameEs = "Tarea $id",
        taskType = type,
        temperatureReadings = 1,
    )

    private fun category(
        id: Int,
        parent: Int?,
        tasks: List<ReportCategoryTasksInner>,
    ) = CategoriesResponseCategoriesInner(
        id = id,
        parentCategoryId = parent,
        namePt = "Seção $id",
        nameEs = "Sección $id",
        sortOrder = id,
        categoryType = CategoriesResponseCategoriesInner.CategoryType.entries.first(),
        tasks = tasks,
    )

    @Test
    fun `report progress counts sections and tasks`() {
        val categories = listOf(
            category(
                1,
                null,
                listOf(
                    task(10, ReportCategoryTasksInner.TaskType.check),
                    task(11, ReportCategoryTasksInner.TaskType.temperature),
                ),
            ),
            category(2, null, listOf(task(20, ReportCategoryTasksInner.TaskType.check_normal))),
        )
        val form = ReportFormState(
            checks = mapOf(10 to true),
            temperatures = mapOf(11 to listOf("4,5")),
            selectedProducts = emptyMap(),
            missingReadings = emptySet(),
        )
        val progress = reportProgress(categories, form)
        assertEquals(1, progress.completedSections)
        assertEquals(2, progress.totalSections)
        assertEquals(2, progress.completedTasks)
        assertEquals(3, progress.totalTasks)
    }

    @Test
    fun `missing temperature sections counts roots once`() {
        val categories = listOf(
            category(1, null, listOf(task(11, ReportCategoryTasksInner.TaskType.temperature))),
            category(2, 1, listOf(task(12, ReportCategoryTasksInner.TaskType.temperature))),
            category(3, null, listOf(task(13, ReportCategoryTasksInner.TaskType.temperature))),
        )
        val missing = setOf(TemperatureSlot(11, 0), TemperatureSlot(12, 0))
        assertEquals(1, missingTemperatureSections(categories, missing))
        assertEquals(2, missingTemperatureSections(categories, missing + TemperatureSlot(13, 0)))
        assertEquals(0, missingTemperatureSections(categories, emptySet()))
    }

    @Test
    fun `spanish strings carry no voseo and portuguese strings no fleteros or check`() {
        val es = resFile("values-es/strings.xml").readText()
            .replace(Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL), "")
        val voseo = listOf(
            "volvé", "verificá", "intentá", "probá", "revisá", "esperá", "completá",
            "seleccioná", "elegí", "tenés", "podés", "hacé", "actualizá", "enviá",
            "abrí", "corregí", "entrá", "reabrí", "reintentá", "escribí", "agregá",
            "ajustá", "indicá", "informá", "publicá", "generá", "reenvialos",
            "reactivalo", "publicalo",
        )
        voseo.forEach { word ->
            assertFalse("voseo en values-es: $word", Regex("\\b$word\\b", RegexOption.IGNORE_CASE).containsMatchIn(es))
        }
        val pt = resFile("values/strings.xml").readText()
        val ptValues = Regex("""<string name="[^"]+">([^<]*)</string>""")
            .findAll(pt).map { it.groupValues[1] }.joinToString(" ")
        assertFalse("fletero en valores pt", Regex("\\bfleteros?\\b", RegexOption.IGNORE_CASE).containsMatchIn(ptValues))
        assertFalse("Check en valores pt", Regex("\\bCheck\\b").containsMatchIn(ptValues))
    }

    private fun resFile(subpath: String): File {
        val candidates = listOf(
            File("src/main/res", subpath),
            File("app/src/main/res", subpath),
            File("packages/android/app/src/main/res", subpath),
        )
        return candidates.firstOrNull { it.exists() }
            ?: error("Could not find resource file for $subpath in candidates: $candidates")
    }
}
