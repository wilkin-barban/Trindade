import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';
import { codeKey, operatorKey } from '../modules/massas/massas-reconcile.js';
import { expireArmedDispatchUnits } from '../modules/integration/aero.dispatch-units.service.js';

/**
 * Revisión 25 → 26: auditoría de despacho (hallazgos 16/12/2026).
 *
 * 1. Unidades `armed` huérfanas cuyo ticket nunca se canjeó y ya venció o fue
 *    purgado se resuelven `failed` (caso #557).
 * 2. Trazabilidad: el backfill de la 23 asignó algunos ENT_LAN vistos por
 *    primera vez antes de que el lanzamiento existiera, porque usaba la
 *    última lectura que trajo el asiento y no la primera. Se reasignan las
 *    unidades reconciliadas en orden cronológico de armado, cada una al
 *    primer asiento coincidente visto por primera vez después de armarse y
 *    no consumido por otra. Un asiento exceso (duplicado real) queda sin
 *    asignar, que es la verdad auditable. Si no hay asiento elegible, la
 *    asignación actual se conserva: nunca se inventa ni se pierde una.
 *
 * Sin tablas nuevas: el detalle de asientos descartados del espejo que este
 * PR traía originalmente quedó supersecado por la revisión 25 (PR #27), que
 * creó `aero_movement_skipped_seats` con su registro; aquí no se duplica.
 */


function tableExists(db: Database.Database, table: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

function parseNames(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

interface ReconciledUnit {
  id: number;
  movement_date: string;
  side: 'E' | 'S';
  product_code: string;
  quantity: number;
  operator_names: string;
  armed_at: string;
  resolved_ent_lan: number | null;
  resolved_snapshot_id: number | null;
}

interface MirrorSeat {
  ent_lan: number;
  product_code: string;
  quantity: number;
  entry_date: string;
  operator_name: string;
  movement_type: 'E' | 'S';
  first_snapshot_id: number;
  first_at: string;
}

export function repairDispatchTraceability(db: Database.Database): number {
  if (
    !tableExists(db, 'aero_dispatch_units') ||
    !tableExists(db, 'aero_movements') ||
    !tableExists(db, 'aero_movement_snapshots')
  ) {
    return 0;
  }
  const units = db
    .prepare(
      `SELECT id, movement_date, side, product_code, quantity, operator_names,
              armed_at, resolved_ent_lan, resolved_snapshot_id
         FROM aero_dispatch_units
        WHERE status = 'reconciled' AND resolved_ent_lan IS NOT NULL
        ORDER BY armed_at ASC, id ASC`,
    )
    .all() as ReconciledUnit[];
  if (units.length === 0) return 0;
  const seats = db
    .prepare(
      `SELECT m.ent_lan, m.product_code, m.quantity, m.entry_date, m.operator_name,
              m.movement_type, m.first_snapshot_id, s.created_at AS first_at
         FROM aero_movements m
         JOIN aero_movement_snapshots s ON s.id = m.first_snapshot_id
        ORDER BY s.created_at ASC, m.ent_lan ASC, m.id ASC`,
    )
    .all() as MirrorSeat[];

  const consumed = new Set<string>();
  const assignments = new Map<number, MirrorSeat>();
  for (const unit of units) {
    const names = parseNames(unit.operator_names).map(operatorKey);
    const seat = seats.find(
      (candidate) =>
        candidate.movement_type === unit.side &&
        candidate.entry_date === unit.movement_date &&
        codeKey(candidate.product_code) === codeKey(unit.product_code) &&
        Math.round(candidate.quantity * 1000) === Math.round(unit.quantity * 1000) &&
        names.includes(operatorKey(candidate.operator_name)) &&
        candidate.first_at >= unit.armed_at &&
        !consumed.has(`${candidate.ent_lan}|${codeKey(candidate.product_code)}`),
    );
    if (!seat) continue;
    consumed.add(`${seat.ent_lan}|${codeKey(seat.product_code)}`);
    assignments.set(unit.id, seat);
  }

  const now = new Date().toISOString();
  const update = db.prepare(
    `UPDATE aero_dispatch_units
        SET resolved_ent_lan = ?, resolved_snapshot_id = ?, updated_at = ?
      WHERE id = ? AND status = 'reconciled'`,
  );
  let changed = 0;
  for (const unit of units) {
    const seat = assignments.get(unit.id);
    if (!seat) continue;
    if (seat.ent_lan === unit.resolved_ent_lan && seat.first_snapshot_id === unit.resolved_snapshot_id) continue;
    update.run(seat.ent_lan, seat.first_snapshot_id, now, unit.id);
    changed += 1;
  }
  return changed;
}

export function migrateDispatchAudit(db: Database.Database): void {
  db.transaction(() => {
    expireArmedDispatchUnits(db);
    repairDispatchTraceability(db);
    stampSchemaVersion(db, 26);
  }).immediate();
}
