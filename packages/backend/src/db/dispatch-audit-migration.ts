import type Database from 'better-sqlite3';
import { stampSchemaVersion } from './schema-version.js';
import { codeKey, operatorKey } from '../modules/massas/massas-reconcile.js';
import { expireArmedDispatchUnits } from '../modules/integration/aero.dispatch-units.service.js';

/**
 * Revisión 23 → 24: auditoría de despacho/espejo (hallazgos 16/12/2026).
 *
 * 1. `aero_movement_skipped_seats`: detalle de asientos ERP descartados del
 *    espejo (motivo, producto, ENT_LAN). No cambia la regla de conciliación.
 * 2. Unidades `armed` huérfanas cuyo ticket nunca se canjeó y ya venció o fue
 *    purgado se resuelven `failed` (caso #557).
 * 3. Trazabilidad: el backfill de la 23 asignó algunos ENT_LAN vistos por
 *    primera vez antes de que el lanzamiento existiera, porque usaba la
 *    última lectura que trajo el asiento y no la primera. Se reasignan las
 *    unidades reconciliadas en orden cronológico de armado, cada una al
 *    primer asiento coincidente visto por primera vez después de armarse y
 *    no consumido por otra. Un asiento exceso (duplicado real) queda sin
 *    asignar, que es la verdad auditable. Si no hay asiento elegible, la
 *    asignación actual se conserva: nunca se inventa ni se pierde una.
 */

export const SKIPPED_SEATS_DDL = `CREATE TABLE IF NOT EXISTS aero_movement_skipped_seats (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id   INTEGER NOT NULL REFERENCES aero_movement_snapshots(id) ON DELETE CASCADE,
  side          TEXT CHECK (side IN ('E','S')),
  reason        TEXT NOT NULL,
  ent_lan       INTEGER,
  product_code  TEXT,
  quantity      REAL,
  entry_date    TEXT,
  operator_name TEXT,
  movement_type TEXT,
  created_at    TEXT NOT NULL
)`;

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
    db.exec(SKIPPED_SEATS_DDL);
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_skipped_seats_snapshot ' +
        'ON aero_movement_skipped_seats(snapshot_id)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_aero_skipped_seats_reason ' +
        'ON aero_movement_skipped_seats(reason)',
    );
    expireArmedDispatchUnits(db);
    repairDispatchTraceability(db);
    stampSchemaVersion(db, 24);
  }).immediate();
}
