import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { migrateDispatchAudit, repairDispatchTraceability } from './dispatch-audit-migration.js';
import { expireArmedDispatchUnits } from '../modules/integration/aero.dispatch-units.service.js';

function fixture(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    INSERT INTO users VALUES (1);
    CREATE TABLE aero_movement_snapshots (
      id INTEGER PRIMARY KEY, source_kind TEXT, attempt_id TEXT, user_id INTEGER,
      ticket_id INTEGER, movement_date TEXT, sides TEXT, saved_count INTEGER,
      skipped_count INTEGER, raw_hash TEXT, created_at TEXT
    );
    CREATE TABLE aero_movements (
      id INTEGER PRIMARY KEY, movement_date TEXT, ent_lan INTEGER, product_code TEXT,
      product_desc TEXT, quantity REAL, entry_date TEXT, operator_name TEXT,
      movement_type TEXT, synced_at TEXT, first_snapshot_id INTEGER, last_snapshot_id INTEGER
    );
    CREATE TABLE aero_bridge_tickets (
      id INTEGER PRIMARY KEY, attempt_id TEXT, used_at TEXT, expires_at TEXT, created_at TEXT
    );
    CREATE TABLE aero_dispatch_units (
      id INTEGER PRIMARY KEY, attempt_id TEXT, unit_index INTEGER, kind TEXT, source TEXT,
      user_id INTEGER, movement_date TEXT, side TEXT, launch_ids TEXT, movement_id INTEGER,
      item_ids TEXT, product_code TEXT, quantity REAL, operator_names TEXT, status TEXT,
      armed_at TEXT, uncertain_since TEXT, resolved_at TEXT, resolved_snapshot_id INTEGER,
      resolved_ent_lan INTEGER, read_attempt_id TEXT, created_at TEXT, updated_at TEXT
    );
  `);
  return db;
}

function snapshot(db: Database.Database, id: number, createdAt: string): void {
  db.prepare(
    `INSERT INTO aero_movement_snapshots VALUES (?, 'bridge_ticket', ?, 1, NULL, '2026-12-16', '["E"]', 1, 0, NULL, ?)`,
  ).run(id, `snap-${id}`, createdAt);
}

function seat(db: Database.Database, entLan: number, firstSnapshot: number): void {
  db.prepare(
    `INSERT INTO aero_movements VALUES (?, '2026-12-16', ?, '001047', 'MASSA ROLO 2KG', 162,
      '2026-12-16', 'WILKIN', 'E', '2026-12-16T00:00:00.000Z', ?, ?)`,
  ).run(entLan, entLan, firstSnapshot, firstSnapshot);
}

function unit(
  db: Database.Database,
  id: number,
  armedAt: string,
  resolvedEntLan: number | null,
  status = 'reconciled',
  attemptId = `attempt-${id}`,
): void {
  db.prepare(
    `INSERT INTO aero_dispatch_units VALUES (?, ?, 0, 'massas', 'backfill', 1, '2026-12-16', 'E',
      ?, NULL, '[]', '1047', 162, '["WILKIN"]', ?, ?, ?, NULL, NULL, ?, NULL, ?, ?)`,
  ).run(id, attemptId, JSON.stringify([500 + id]), status, armedAt, armedAt, resolvedEntLan, armedAt, armedAt);
}

describe('dispatch audit revision 26', () => {
  it('reassigns identical rows chronologically and leaves the duplicate seat unassigned', () => {
    const db = fixture();
    // Asientos idénticos vistos por primera vez en lecturas sucesivas; el
    // 36871 es el exceso duplicado y ninguna unidad debe quedarse con él
    // cuando la siguiente fila se armó después de verlo.
    snapshot(db, 1, '2026-12-16T09:14:00.000Z'); seat(db, 36862, 1);
    snapshot(db, 2, '2026-12-16T11:06:00.000Z'); seat(db, 36869, 2); seat(db, 36871, 2);
    snapshot(db, 3, '2026-12-16T12:13:00.000Z'); seat(db, 36874, 3);
    snapshot(db, 4, '2026-12-16T13:07:11.000Z'); seat(db, 36878, 4);
    // Asignaciones viejas del backfill: ENT_LAN anteriores a la fila.
    unit(db, 1, '2026-12-16T09:13:55.000Z', 36878);
    unit(db, 2, '2026-12-16T11:05:16.000Z', 36862);
    unit(db, 3, '2026-12-16T12:12:50.000Z', 36869);
    unit(db, 4, '2026-12-16T13:07:07.000Z', 36862);

    assert.equal(repairDispatchTraceability(db), 4);
    const rows = db.prepare('SELECT id, resolved_ent_lan FROM aero_dispatch_units ORDER BY id').all();
    assert.deepEqual(rows, [
      { id: 1, resolved_ent_lan: 36862 },
      { id: 2, resolved_ent_lan: 36869 },
      { id: 3, resolved_ent_lan: 36874 },
      { id: 4, resolved_ent_lan: 36878 },
    ]);
    db.close();
  });

  it('expires orphaned armed units only when the ticket never redeemed', () => {
    const db = fixture();
    const now = new Date('2026-12-16T17:00:00.000Z');
    // Ticket vencido sin canjear: huérfana tipo #557.
    unit(db, 1, '2026-12-16T16:13:47.000Z', null, 'armed', 'expired');
    db.prepare(`INSERT INTO aero_bridge_tickets VALUES (1, 'expired', NULL, '2026-12-16T16:15:47.000Z', '2026-12-16T16:13:47.000Z')`).run();
    // Ticket purgado y gracia cumplida.
    unit(db, 2, '2026-12-16T16:13:47.000Z', null, 'armed', 'purged');
    // Ticket vivo todavía: no tocar.
    unit(db, 3, '2026-12-16T16:59:30.000Z', null, 'armed', 'live');
    db.prepare(`INSERT INTO aero_bridge_tickets VALUES (2, 'live', NULL, '2026-12-16T17:01:30.000Z', '2026-12-16T16:59:30.000Z')`).run();
    // Canjeado: estaría uncertain, pero si quedara armed no se libera.
    unit(db, 4, '2026-12-16T16:13:47.000Z', null, 'armed', 'redeemed');
    db.prepare(`INSERT INTO aero_bridge_tickets VALUES (3, 'redeemed', '2026-12-16T16:14:00.000Z', '2026-12-16T16:15:47.000Z', '2026-12-16T16:13:47.000Z')`).run();

    db.prepare("UPDATE aero_dispatch_units SET source = 'bridge_ticket'").run();
    assert.equal(expireArmedDispatchUnits(db, now), 2);
    const rows = db.prepare('SELECT id, status FROM aero_dispatch_units ORDER BY id').all();
    assert.deepEqual(rows, [
      { id: 1, status: 'failed' },
      { id: 2, status: 'failed' },
      { id: 3, status: 'armed' },
      { id: 4, status: 'armed' },
    ]);
    db.close();
  });

  it('migration stamps revision 26 without creating the skipped-seats table', () => {
    const db = fixture();
    migrateDispatchAudit(db);
    assert.equal(db.pragma('user_version', { simple: true }), 26);
    // La tabla de descartados es de la revisión 25 (PR #27): esta migración
    // no la crea ni la exige.
    const table = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='aero_movement_skipped_seats'",
    ).get();
    assert.equal(table, undefined);
    db.close();
  });
});
