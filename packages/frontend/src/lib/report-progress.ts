import type { CategoryType, FormState, TaskType } from '../components/reports/CategorySection';

/**
 * Progreso del informe por sección (Fase D4): qué secciones están completas
 * antes de guardar, sin inventar una segunda verdad. Se lee del mismo `form`
 * que se envía: una tarea check está hecha si está marcada, una de temperatura
 * si todas sus lecturas tienen valor, y una de productos si hay algo elegido.
 * Los tipos de caja apagados no cuentan: el día no los montó.
 */
export interface ReportSectionProgress {
  categoryId: number;
  namePt: string;
  nameEs: string;
  done: number;
  total: number;
  complete: boolean;
}

function taskDone(task: TaskType, form: FormState): boolean {
  if (task.task_type === 'temperature') {
    const readings = form.temperatures[task.id] ?? [];
    return Array.from({ length: task.temperature_readings }, (_, index) => readings[index]).every(
      (value) => value !== undefined && value.trim() !== '' && Number.isFinite(Number(value)),
    );
  }
  if (task.task_type === 'check_assai' || task.task_type === 'check_normal') {
    return (form.selectedProducts?.[task.id]?.length ?? 0) > 0 || form.items[task.id] === true;
  }
  return form.items[task.id] === true;
}

export function reportProgress(
  categories: readonly CategoryType[],
  form: FormState,
  excludeRootIds: readonly number[] = [],
): ReportSectionProgress[] {
  const disabled = new Set(form.disabledBoxTypeIds ?? []);
  const excluded = new Set(excludeRootIds);
  return categories
    .filter((category) => !category.parent_category_id && !excluded.has(category.id))
    .map((root) => {
      const children = categories.filter(
        (child) => child.parent_category_id === root.id && !disabled.has(child.id),
      );
      const tasks = [...root.tasks, ...children.flatMap((child) => child.tasks)];
      const done = tasks.filter((task) => taskDone(task, form)).length;
      return {
        categoryId: root.id,
        namePt: root.name_pt,
        nameEs: root.name_es,
        done,
        total: tasks.length,
        complete: tasks.length > 0 && done === tasks.length,
      };
    })
    .filter((section) => section.total > 0);
}
