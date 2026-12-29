import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { migrateSkippedSeats } from './skipped-seats-migration.js';
import { requiredTablesFor, SCHEMA_TABLES } from './schema-version.js';

/**
 * Revisión 24 → 25: la tabla de identidad de descartados del espejo es
 * aditiva, sella la 25 y no exige nada a una base 24 (que es justo la que
 * tiene que poder migrar).
 */
describe('revisión 25: identidad de asientos descartados del espejo', () => {
  function dbAtRevision24(): Database.Database {
    const db = new Database(':memory:');
    db.exec(
      `CREATE TABLE aero_movement_snapshots (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         source_kind TEXT NOT NULL,
         attempt_id TEXT NOT NULL UNIQUE,
         user_id INTEGER NOT NULL,
         movement_date TEXT NOT NULL,
         sides TEXT NOT NULL,
         saved_count INTEGER NOT NULL,
         skipped_count INTEGER NOT NULL,
         created_at TEXT NOT NULL
       )`,
    );
    db.pragma('user_version = 24');
    return db;
  }

  it('crea la tabla con sus columnas de identidad y sella la revisión 25', () => {
    const db = dbAtRevision24();
    migrateSkippedSeats(db);
    assert.equal(db.pragma('user_version', { simple: true }), 25);
    const columns = db
      .prepare("SELECT name FROM pragma_table_info('aero_movement_skipped_seats') ORDER BY cid")
      .pluck()
      .all() as string[];
    assert.deepEqual(columns, [
      'id',
      'snapshot_id',
      'side',
      'reason',
      'ent_lan',
      'product_code',
      'product_desc',
      'quantity',
      'entry_date',
      'operator_name',
      'movement_type',
      'created_at',
    ]);
    db.close();
  });

  it('es idempotente y conserva las filas ya registradas', () => {
    const db = dbAtRevision24();
    migrateSkippedSeats(db);
    db.prepare(
      `INSERT INTO aero_movement_snapshots
         (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at)
       VALUES ('bridge_ticket', 'att-1', 1, '2026-12-21', '["E"]', 18, 1, '2026-12-21T15:07:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO aero_movement_skipped_seats
         (snapshot_id, side, reason, ent_lan, product_code, product_desc, quantity,
          entry_date, operator_name, movement_type, created_at)
       VALUES (1, 'E', 'missing_product_desc', 36813, '000039', NULL, 528,
               '2026-12-21', 'JOSIANE', 'E', '2026-12-21T15:07:00.000Z')`,
    ).run();
    migrateSkippedSeats(db);
    assert.equal(db.pragma('user_version', { simple: true }), 25);
    const row = db
      .prepare('SELECT reason, ent_lan, product_code, quantity, operator_name FROM aero_movement_skipped_seats')
      .get() as { reason: string; ent_lan: number; product_code: string; quantity: number; operator_name: string };
    assert.deepEqual(row, {
      reason: 'missing_product_desc',
      ent_lan: 36813,
      product_code: '000039',
      quantity: 528,
      operator_name: 'JOSIANE',
    });
    db.close();
  });

  it('la tabla solo se exige desde la revisión 25', () => {
    assert.equal(requiredTablesFor(24).includes('aero_movement_skipped_seats'), false);
    assert.equal(requiredTablesFor(25).includes('aero_movement_skipped_seats'), true);
    assert.ok(SCHEMA_TABLES.includes('aero_movement_skipped_seats'));
  });
});
