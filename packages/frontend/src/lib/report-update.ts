import type { ReportItemPayload } from './report-items';

export type ReportTurno = 'tarde' | 'noite';

export interface ReportTemperaturePayload {
  location: string;
  readingIndex: number;
  value: number;
}

export interface ReportSections {
  turno: ReportTurno;
  notes: string | null;
  items: ReportItemPayload[];
  temperatures: ReportTemperaturePayload[];
}

export interface ReportPatch {
  turno?: ReportTurno;
  notes?: string | null;
  items?: ReportItemPayload[];
  temperatures?: ReportTemperaturePayload[];
}

/**
 * Builds the partial PATCH body from the sections the operator actually changed.
 *
 * The server already applies only the fields a body carries; sending every section on each save
 * rewrote the item and temperature tables and their order even when only a note changed. Comparing
 * each section against the snapshot taken when the form was loaded keeps the untouched tables untouched.
 */
export function changedReportSections(initial: ReportSections, current: ReportSections): ReportPatch {
  const patch: ReportPatch = {};
  if (initial.turno !== current.turno) patch.turno = current.turno;
  if (initial.notes !== current.notes) patch.notes = current.notes;
  if (JSON.stringify(initial.items) !== JSON.stringify(current.items)) patch.items = current.items;
  if (JSON.stringify(initial.temperatures) !== JSON.stringify(current.temperatures)) {
    patch.temperatures = current.temperatures;
  }
  return patch;
}
