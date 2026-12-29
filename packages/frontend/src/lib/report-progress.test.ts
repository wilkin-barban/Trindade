import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reportProgress } from './report-progress';
import type { CategoryType, FormState } from '../components/reports/CategorySection';

const categories: CategoryType[] = [
  {
    id: 1, name_pt: 'Higiene', name_es: 'Higiene', sort_order: 1,
    tasks: [
      { id: 11, category_id: 1, name_pt: 'Piso', name_es: 'Piso', task_type: 'check', sort_order: 1, temperature_readings: 1 },
      { id: 12, category_id: 1, name_pt: 'Câmara', name_es: 'Cámara', task_type: 'temperature', sort_order: 2, temperature_readings: 2 },
    ],
  },
  {
    id: 2, name_pt: 'Caixas', name_es: 'Cajas', sort_order: 2, tasks: [],
  },
  {
    id: 3, parent_category_id: 2, name_pt: 'Pequenas', name_es: 'Pequeñas', sort_order: 3,
    tasks: [
      { id: 31, category_id: 3, name_pt: 'Quadrada', name_es: 'Cuadrada', task_type: 'check_normal', sort_order: 1, temperature_readings: 1 },
    ],
  },
];

describe('reportProgress', () => {
  it('cuenta check, temperaturas completas y productos elegidos por sección', () => {
    const form: FormState = {
      items: { 11: true },
      temperatures: { 12: ['-18', ''] },
      selectedProducts: { 31: ['Massa'] },
    };
    assert.deepEqual(reportProgress(categories, form), [
      { categoryId: 1, namePt: 'Higiene', nameEs: 'Higiene', done: 1, total: 2, complete: false },
      { categoryId: 2, namePt: 'Caixas', nameEs: 'Cajas', done: 1, total: 1, complete: true },
    ]);
  });

  it('un tipo de caja apagado no bloquea la sección', () => {
    const form: FormState = { items: {}, temperatures: {}, selectedProducts: {}, disabledBoxTypeIds: [3] };
    assert.deepEqual(reportProgress(categories, form).map((s) => s.categoryId), [1]);
  });
});
