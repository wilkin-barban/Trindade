import test from 'node:test';
import assert from 'node:assert/strict';
import { changedReportSections, type ReportSections } from './report-update';

const base: ReportSections = {
  turno: 'tarde',
  notes: 'sem sal',
  items: [
    { taskId: 1, checked: true },
    { taskId: 2, checked: false, selectedProducts: ['Rolo 500'] },
  ],
  temperatures: [{ location: 'Câmara Fria', readingIndex: 1, value: -18 }],
};

test('sending only the notes omits items, temperatures and turno', () => {
  const patch = changedReportSections(base, { ...base, notes: 'faltou o lacre' });
  assert.deepEqual(patch, { notes: 'faltou o lacre' });
});

test('clearing the notes travels as an explicit null', () => {
  assert.deepEqual(changedReportSections(base, { ...base, notes: null }), { notes: null });
});

test('a check change sends the complete items array in catalogue order', () => {
  const items = [base.items[0], { ...base.items[1], checked: true }];
  const patch = changedReportSections(base, { ...base, items });
  assert.deepEqual(Object.keys(patch), ['items']);
  assert.deepEqual(patch.items, items);
});

test('a reading change sends the complete temperature set and nothing else', () => {
  const temperatures = [
    { location: 'Câmara Fria', readingIndex: 1, value: -17 },
    { location: 'Câmara Fria', readingIndex: 2, value: -20 },
  ];
  const patch = changedReportSections(base, { ...base, temperatures });
  assert.deepEqual(patch, { temperatures });
});

test('a shift change sends only turno', () => {
  assert.deepEqual(changedReportSections(base, { ...base, turno: 'noite' }), { turno: 'noite' });
});

test('an untouched form produces an empty patch', () => {
  assert.deepEqual(changedReportSections(base, { ...base }), {});
});
