package com.trindade.app.reports

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.trindade.app.R
import com.trindade.app.contract.models.CategoriesResponseCategoriesInner
import com.trindade.app.contract.models.ProductsResponse
import com.trindade.app.contract.models.ReportCategoryTasksInner

/**
 * The report form's own state: what the operator has answered, plus the offers the product tasks choose
 * from. Held apart from either screen's `UiState` so that the form does not know which screen is drawing
 * it -- the generator seeds an empty one, the edit surface will seed one from a report, and both hand the
 * same shape to the same composables.
 */
data class ReportFormState(
    /** One boolean per `check`, `check_assai` and `check_normal` task. */
    val checks: Map<Int, Boolean> = emptyMap(),
    /** One entry per `temperature` task, holding exactly `temperatureReadings` readings. */
    val temperatures: Map<Int, List<String>> = emptyMap(),
    /** The names selected per product-check task. */
    val selectedProducts: Map<Int, Set<String>> = emptyMap(),
    /** The product lists the server offered, or null while they have not arrived. */
    val offers: ProductsResponse? = null,
    /**
     * The box types the operator said this report does not mount, by their category's id.
     *
     * Off by absence rather than by a `true`: a report already recorded with both types -- and every form
     * the generator opens -- starts with both of them on, so the switch answers a question the operator
     * asks rather than one it assumed. A type this set does not name is drawn and can be marked.
     */
    val disabledBoxTypeIds: Set<Int> = emptySet(),
    /**
     * The readings the form still owes, as the two screens computed them.
     *
     * It travels in the form rather than being derived here because the rule is
     * `missingTemperatureReadings`'s, in `ReportPayload.kt`, and the form's job is to draw it: the screens
     * hand this the same set they withheld the save from, so the field an operator sees in red and the
     * sentence the screen shows under it can never be about two different readings.
     */
    val missingReadings: Set<TemperatureSlot> = emptySet(),
) {
    /**
     * The slots of one task's readings that are still owed, which is what its fields are marked from.
     *
     * By task because the block draws one task: a set of global slots handed to every block would make
     * each one filter the whole form's list, and the answer it needs is a handful of indices.
     */
    fun missingIndices(taskId: Int): Set<Int> =
        missingReadings.filterTo(mutableSetOf()) { it.taskId == taskId }.mapTo(mutableSetOf()) { it.index }

    /** Whether the box type with this category id is one this report mounts. */
    fun boxTypeEnabled(categoryId: Int): Boolean = categoryId !in disabledBoxTypeIds
}

/**
 * One category of the form: its tasks, and its children's, nested.
 *
 * `readOnly` is the server's answer rendered rather than recomputed: this screen never decides whether an
 * operator may edit -- `canEdit` and `readOnly` come from the report and are passed straight through --
 * and in read-only mode the controls are disabled so that a tap cannot reach a callback that would send
 * nothing.
 */
@Composable
fun CategoryForm(
    category: CategoriesResponseCategoriesInner,
    children: List<CategoriesResponseCategoriesInner>,
    form: ReportFormState,
    readOnly: Boolean = false,
    onCheckChange: (Int, Boolean) -> Unit,
    onProductToggle: (Int, String, Boolean) -> Unit,
    onTemperatureChange: (Int, Int, String) -> Unit,
    onBoxTypeChange: (Int, Boolean) -> Unit = { _, _ -> },
    depth: Int = 0,
) {
    val isSpanish = isSpanishLocale()
    Column(modifier = Modifier.fillMaxWidth().padding(start = (depth * 16).dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = localizedName(category.namePt, category.nameEs, isSpanish),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            // D4: el avance de la seccion junto a su nombre, para saber donde falta sin recorrerla.
            if (depth == 0) {
                val section = reportSectionProgress(category, children, form)
                if (section.totalTasks > 0) {
                    Text(
                        text = "${section.completedTasks}/${section.totalTasks}",
                        style = MaterialTheme.typography.labelMedium,
                        color = if (section.isComplete) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
            }
        }
        HorizontalDivider()

        TaskBlocks(
            category = category,
            form = form,
            readOnly = readOnly,
            onCheckChange = onCheckChange,
            onProductToggle = onProductToggle,
            onTemperatureChange = onTemperatureChange,
        )

        // The children beside their parent, which is the shape the endpoint serves -- its order is
        // `COALESCE(parent_category_id, id), sort_order, id` -- and the shape the web's own component
        // draws. Each child is drawn as a type of box: its own name, the switch that says whether the
        // report mounts it, and its products under it. The switch is drawn for every nested category,
        // which in this endpoint is exactly "Montagem das Caixas" and its two types -- `Caixas pequenas`
        // and `Caixas Assai` -- without matching a category by name: a section that nests children is a
        // section of types, and one an administrator renames stays switchable.
        //
        // The child's own heading is the row below rather than a title with a switch under it: one name
        // for one thing, and the switch on the line the operator is already reading.
        children.forEach { child ->
            val enabled = form.boxTypeEnabled(child.id)

            BoxTypeSwitchRow(
                label = localizedName(child.namePt, child.nameEs, isSpanish),
                enabled = enabled,
                readOnly = readOnly,
                onEnabledChange = { onBoxTypeChange(child.id, it) },
                depth = depth + 1,
            )

            // A type that is not mounted has nothing to choose: its blocks are drawn only while its switch
            // is on, so the operator reads the two types of box as two decisions and the products of the one
            // they mounted. The boxes already recorded stay in the form's state -- switching a type off is
            // how they are dropped from the report -- but a checklist that cannot be marked is a screenful of
            // disabled controls, which is what this used to be.
            if (enabled) {
                TaskBlocks(
                    category = child,
                    form = form,
                    readOnly = readOnly,
                    onCheckChange = onCheckChange,
                    onProductToggle = onProductToggle,
                    onTemperatureChange = onTemperatureChange,
                    depth = depth + 1,
                )
            }
        }
    }
}

/**
 * The tasks of one category, drawn without its heading.
 *
 * Split out of [CategoryForm] because the form draws these twice with different headings: a root under
 * its own title, and a nested box type under the row that carries its switch. The tasks are the same
 * either way, and the switch is only ever about whether they may be marked.
 */
@Composable
private fun TaskBlocks(
    category: CategoriesResponseCategoriesInner,
    form: ReportFormState,
    readOnly: Boolean,
    onCheckChange: (Int, Boolean) -> Unit,
    onProductToggle: (Int, String, Boolean) -> Unit,
    onTemperatureChange: (Int, Int, String) -> Unit,
    depth: Int = 0,
) {
    val isSpanish = isSpanishLocale()
    Column(modifier = Modifier.fillMaxWidth().padding(start = (depth * 16).dp)) {
        category.tasks.forEach { task ->
            when (task.taskType) {
                ReportCategoryTasksInner.TaskType.check ->
                    CheckRow(
                        label = localizedName(task.namePt, task.nameEs, isSpanish),
                        checked = form.checks[task.id] == true,
                        readOnly = readOnly,
                        onCheckedChange = { onCheckChange(task.id, it) },
                    )

                ReportCategoryTasksInner.TaskType.check_assai ->
                    ProductCheckBlock(
                        task = task,
                        offered = form.offers?.assai.orEmpty().map { it.value },
                        selected = form.selectedProducts[task.id].orEmpty(),
                        readOnly = readOnly,
                        onToggle = { product, chosen -> onProductToggle(task.id, product, chosen) },
                    )

                ReportCategoryTasksInner.TaskType.check_normal ->
                    ProductCheckBlock(
                        task = task,
                        offered = form.offers?.normal.orEmpty().map { it.value },
                        selected = form.selectedProducts[task.id].orEmpty(),
                        readOnly = readOnly,
                        onToggle = { product, chosen -> onProductToggle(task.id, product, chosen) },
                    )

                ReportCategoryTasksInner.TaskType.temperature ->
                    TemperatureBlock(
                        task = task,
                        readings = form.temperatures[task.id].orEmpty(),
                        missing = form.missingIndices(task.id),
                        readOnly = readOnly,
                        onChange = { index, value -> onTemperatureChange(task.id, index, value) },
                    )
            }
        }
    }
}

@Composable
private fun CheckRow(
    label: String,
    checked: Boolean,
    readOnly: Boolean = false,
    onCheckedChange: (Boolean) -> Unit,
) {
    // The row is the control, as in `BoxTypeSwitchRow`: the label and the box share one toggleable node,
    // so a screen reader announces the task's name with its state, and the target is 48 dp tall. The
    // checkbox itself carries no handler to avoid a second toggle target in the same row.
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .minimumInteractiveComponentSize()
            .toggleable(
                value = checked,
                enabled = !readOnly,
                role = Role.Checkbox,
                onValueChange = onCheckedChange,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = !readOnly)
        Text(text = label, style = MaterialTheme.typography.bodyLarge)
    }
}

/**
 * The switch that says whether one type of box is mounted in this report.
 *
 * The label is the category's own name and the switch sits above the blocks it governs: switching a type
 * off hides the boxes of that type, because a type that is not mounted is not a list to read through.
 *
 * The whole row is the control, not just the switch: it is tapped with gloves on, so the target is 48 dp
 * tall and the label toggles it as well, and a row that carries its own name is the only shape a screen
 * reader can announce as one switch. The switch itself is drawn without a handler for that reason -- two
 * toggle targets on one line would answer the same tap twice.
 */
@Composable
private fun BoxTypeSwitchRow(
    label: String,
    enabled: Boolean,
    readOnly: Boolean,
    onEnabledChange: (Boolean) -> Unit,
    depth: Int = 0,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = (depth * 16).dp, top = 8.dp)
            .defaultMinSize(minHeight = 48.dp)
            // `enabled` is the server's read-only answer, not the switch's own value: the switch has to
            // stay tappable to be switched back on, and only a report that may not be edited takes that
            // away.
            .toggleable(
                value = enabled,
                enabled = !readOnly,
                role = Role.Switch,
                onValueChange = onEnabledChange,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        Switch(checked = enabled, onCheckedChange = null, enabled = !readOnly)
    }
}

/**
 * A check plus the products that belong to it.
 *
 * The products are chips rather than a list of checkboxes because they are a set chosen from a short
 * offer, and the count selected is the thing the operator is answering.
 */
@Composable
private fun ProductCheckBlock(
    task: ReportCategoryTasksInner,
    offered: List<String>,
    selected: Set<String>,
    readOnly: Boolean = false,
    onToggle: (String, Boolean) -> Unit,
) {
    val isSpanish = isSpanishLocale()
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(text = localizedName(task.namePt, task.nameEs, isSpanish), style = MaterialTheme.typography.bodyLarge)
        }

        if (offered.isEmpty()) {
            // Said rather than shown as an empty row: no chips and no explanation would read as
            // "this task has no products", which is a different statement from "the list did not load".
            Text(
                text = stringResource(R.string.report_products_unavailable),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
            return@Column
        }

        offered.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                row.forEach { product ->
                    FilterChip(
                        selected = product in selected,
                        onClick = {
                            if (readOnly) return@FilterChip
                            onToggle(product, product !in selected)
                        },
                        label = { Text(product) },
                        enabled = !readOnly,
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp).minimumInteractiveComponentSize(),
                    )
                }
            }
        }
    }
}

/**
 * A temperature task, with one field per reading the task declares.
 *
 * The number of fields comes from the task, not from what has been typed: an export refuses a report
 * missing a reading, so the form has to show how many it owes from the start rather than growing as
 * the operator fills it in.
 *
 * [missing] marks the fields the form still owes, and it is what makes the block the place the sentence
 * above the save points to: on a form taller than the screen, "Falta colocar as temperaturas" without a
 * mark on the readings is a sentence about a field somewhere, and the operator has to hunt for it. The
 * mark is drawn only for an editable form -- a report the server called read-only owes nothing to
 * whoever is reading it, and red fields there would read as something to fix on a form with nothing to
 * press.
 *
 * Each field carries a `±` action, and its reason is Android's own: `KeyboardType.Decimal` is the unsigned
 * decimal input type, so the numeric keypad an operator gets has no minus key while a cold chamber is read
 * below zero. The action makes the sign reachable on any keyboard, including the numeric layouts with no
 * symbol page, and it writes back through the same `onChange` the field does -- so the reading stays in the
 * state the screens hoist rather than in the control, which is what keeps it from being lost when the list
 * recycles.
 */
@Composable
private fun TemperatureBlock(
    task: ReportCategoryTasksInner,
    readings: List<String>,
    missing: Set<Int> = emptySet(),
    readOnly: Boolean = false,
    onChange: (Int, String) -> Unit,
) {
    val isSpanish = isSpanishLocale()
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(text = localizedName(task.namePt, task.nameEs, isSpanish), style = MaterialTheme.typography.bodyLarge)
        Spacer(Modifier.height(4.dp))

        readings.forEachIndexed { index, value ->
            OutlinedTextField(
                value = value,
                onValueChange = {
                    if (readOnly) return@OutlinedTextField
                    // Sanitized here rather than on save: the field is what the operator sees, so a `-` they
                    // typed at the end has to move to the front the moment it is written, not at the moment
                    // the report is.
                    onChange(index, sanitizeTemperatureInput(it))
                },
                label = { Text(stringResource(R.string.report_temperature_reading_label, index + 1)) },
                suffix = { Text("°C", style = MaterialTheme.typography.bodyMedium) },
                singleLine = true,
                isError = !readOnly && index in missing,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                enabled = !readOnly,
                trailingIcon = {
                    val signDescription = stringResource(R.string.report_temperature_sign_toggle, index + 1)
                    IconButton(
                        onClick = { onChange(index, toggledSign(value)) },
                        enabled = !readOnly,
                        modifier = Modifier
                            .size(48.dp)
                            .minimumInteractiveComponentSize()
                            .semantics { contentDescription = signDescription },
                    ) {
                        // The glyph stays visible; the description belongs to the button alone, so the
                        // screen reader hears the reading it flips and not also a bare "plus-minus".
                        Text(
                            text = "±",
                            style = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.clearAndSetSemantics { },
                        )
                    }
                },
                modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
            )
        }
    }
}

@Composable
private fun isSpanishLocale(): Boolean =
    LocalConfiguration.current.locales.get(0)?.language?.startsWith("es") == true

private fun localizedName(namePt: String, nameEs: String, isSpanish: Boolean): String =
    if (isSpanish && nameEs.isNotBlank()) nameEs else namePt.ifBlank { nameEs }



/** El avance de una sección del reporte: tareas completadas sobre el total que se dibuja. */
data class ReportSectionProgress(val completedTasks: Int, val totalTasks: Int) {
    val isComplete: Boolean get() = totalTasks > 0 && completedTasks == totalTasks
}

/** El avance del formulario entero, en secciones y en tareas (D4). */
data class ReportProgress(
    val completedSections: Int,
    val totalSections: Int,
    val completedTasks: Int,
    val totalTasks: Int,
)

/**
 * Si una tarea ya está respondida.
 *
 * Una verificación marcada, una temperatura con todas sus lecturas y una verificación de
 * productos con al menos un producto elegido. Es un contador de avance, no una regla de
 * guardado: lo único que el servidor exige son las temperaturas, y eso sigue decidiéndolo
 * `missingTemperatureReadings`.
 */
internal fun isReportTaskComplete(task: ReportCategoryTasksInner, form: ReportFormState): Boolean =
    when (task.taskType) {
        ReportCategoryTasksInner.TaskType.check -> form.checks[task.id] == true
        ReportCategoryTasksInner.TaskType.check_assai,
        ReportCategoryTasksInner.TaskType.check_normal,
        -> form.selectedProducts[task.id].orEmpty().isNotEmpty()
        ReportCategoryTasksInner.TaskType.temperature ->
            form.temperatures[task.id].orEmpty().isNotEmpty() && form.missingIndices(task.id).isEmpty()
    }

/** Las tareas que una sección dibuja: las suyas y las de los tipos de caja encendidos. */
internal fun reportSectionTasks(
    category: CategoriesResponseCategoriesInner,
    children: List<CategoriesResponseCategoriesInner>,
    form: ReportFormState,
): List<ReportCategoryTasksInner> =
    category.tasks + children.filter { form.boxTypeEnabled(it.id) }.flatMap { it.tasks }

internal fun reportSectionProgress(
    category: CategoriesResponseCategoriesInner,
    children: List<CategoriesResponseCategoriesInner>,
    form: ReportFormState,
): ReportSectionProgress {
    val tasks = reportSectionTasks(category, children, form)
    return ReportSectionProgress(
        completedTasks = tasks.count { isReportTaskComplete(it, form) },
        totalTasks = tasks.size,
    )
}

/** El avance total sobre las categorías raíz que el formulario dibuja. */
internal fun reportProgress(
    categories: List<CategoriesResponseCategoriesInner>,
    form: ReportFormState,
): ReportProgress {
    val roots = categories.filter { it.parentCategoryId == null }
    val sections = roots.map { root ->
        reportSectionProgress(root, categories.filter { it.parentCategoryId == root.id }, form)
    }.filter { it.totalTasks > 0 }
    return ReportProgress(
        completedSections = sections.count { it.isComplete },
        totalSections = sections.size,
        completedTasks = sections.sumOf { it.completedTasks },
        totalTasks = sections.sumOf { it.totalTasks },
    )
}

/**
 * Cuántas secciones raíz deben todavía una lectura de temperatura.
 *
 * Es lo que el error de guardado nombra (D4): "faltan las temperaturas" a secas obligaba a
 * recorrer el formulario entero; el número de secciones, junto al contador de cada
 * encabezado, dice dónde mirar. Los nombres no viajan porque el ViewModel no conoce el
 * idioma de la pantalla y un nombre en el otro idioma sería la mezcla que se está corrigiendo.
 */
internal fun missingTemperatureSections(
    categories: List<CategoriesResponseCategoriesInner>,
    missing: Set<TemperatureSlot>,
): Int {
    if (missing.isEmpty()) return 0
    val missingTaskIds = missing.mapTo(mutableSetOf()) { it.taskId }
    return categories.filter { it.parentCategoryId == null }.count { root ->
        val own = root.tasks.any { it.id in missingTaskIds }
        val child = categories
            .filter { it.parentCategoryId == root.id }
            .any { category -> category.tasks.any { it.id in missingTaskIds } }
        own || child
    }
}

/**
 * La tarjeta de avance del Relatório (D4): secciones y tareas completadas con su barra.
 *
 * El formulario son decenas de tareas en un solo scroll; sin esto el operario no sabe
 * cuánto le falta hasta llegar al final. Se dibuja igual en el alta y en la edición.
 */
@Composable
fun ReportProgressCard(
    categories: List<CategoriesResponseCategoriesInner>,
    form: ReportFormState,
    modifier: Modifier = Modifier,
) {
    val progress = reportProgress(categories, form)
    if (progress.totalTasks == 0) return
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = stringResource(
                    R.string.report_progress_sections,
                    progress.completedSections,
                    progress.totalSections,
                ),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = stringResource(
                    R.string.report_progress_tasks,
                    progress.completedTasks,
                    progress.totalTasks,
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            LinearProgressIndicator(
                progress = { progress.completedTasks.toFloat() / progress.totalTasks.toFloat() },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
