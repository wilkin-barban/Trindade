import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrateDatabase } from './migrations.js';
import { SCHEMA_VERSION, readSchemaReport } from './schema-version.js';
import { expectedSchemaShape, observeSchemaShape, schemaShapeIssues } from './schema-shape.js';

const schema = readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8');
const seed = readFileSync(join(import.meta.dirname, 'seed.sql'), 'utf8');

/**
 * Forma de la revisión 26 de las dos tablas: idéntica a la de `schema.sql`
 * salvo el `NOT NULL` de `user_id`, que es lo único que la 27 retira.
 */
function makeRevisionTwentySixShape(db: Database.Database): void {
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE aero_dispatch_units');
  db.exec('DROP TABLE aero_movement_snapshots');
  db.exec(`CREATE TABLE aero_movement_snapshots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    source_kind   TEXT NOT NULL CHECK (source_kind IN ('bridge_ticket','android_read_attempt')),
    attempt_id    TEXT NOT NULL UNIQUE,
    user_id       INTEGER NOT NULL REFERENCES users(id),
    ticket_id     INTEGER REFERENCES aero_bridge_tickets(id) ON DELETE SET NULL,
    movement_date TEXT NOT NULL,
    sides         TEXT NOT NULL,
    saved_count   INTEGER NOT NULL,
    skipped_count INTEGER NOT NULL,
    raw_hash      TEXT,
    created_at    TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX idx_aero_movement_snapshots_date ON aero_movement_snapshots(movement_date)');
  db.exec(`CREATE TABLE aero_dispatch_units (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id           TEXT    NOT NULL,
    unit_index           INTEGER NOT NULL,
    kind                 TEXT    NOT NULL CHECK(kind IN ('massas','salida')),
    source               TEXT    NOT NULL CHECK(source IN ('bridge_ticket','android_claim','backfill')),
    user_id              INTEGER NOT NULL REFERENCES users(id),
    movement_date        TEXT    NOT NULL,
    side                 TEXT    NOT NULL CHECK(side IN ('E','S')),
    launch_ids           TEXT    NOT NULL DEFAULT '[]',
    movement_id          INTEGER REFERENCES salida_movements(id) ON DELETE CASCADE,
    item_ids             TEXT    NOT NULL DEFAULT '[]',
    product_code         TEXT    NOT NULL,
    quantity             REAL    NOT NULL,
    operator_names       TEXT    NOT NULL DEFAULT '[]',
    status               TEXT    NOT NULL CHECK(status IN ('armed','uncertain','confirmed','failed','reconciled','verified_absent')),
    armed_at             TEXT    NOT NULL,
    uncertain_since      TEXT,
    resolved_at          TEXT,
    resolved_snapshot_id INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
    resolved_ent_lan     INTEGER,
    read_attempt_id      TEXT,
    created_at           TEXT    NOT NULL,
    updated_at           TEXT    NOT NULL,
    UNIQUE(attempt_id, unit_index)
  )`);
  db.exec('CREATE INDEX idx_aero_dispatch_units_status_date_side ON aero_dispatch_units(status, movement_date, side)');
  db.exec('CREATE INDEX idx_aero_dispatch_units_movement ON aero_dispatch_units(movement_id)');
  db.exec('CREATE INDEX idx_aero_dispatch_units_attempt ON aero_dispatch_units(attempt_id)');
  db.pragma('user_version = 26');
  db.pragma('foreign_keys = ON');
}

describe('revisión 27 (user_id nullable en snapshots y dispatch units)', () => {
  it('migra una base en 26 conservando las filas y el user_id, y la forma final coincide con schema.sql', () => {
    const db = new Database(':memory:');
    db.exec(schema);
    db.exec(seed);
    makeRevisionTwentySixShape(db);

    const roleId = db.prepare("SELECT id FROM roles WHERE name = 'Trabalhador'").pluck().get() as number;
    const userId = Number(
      db
        .prepare('INSERT INTO users (username, password_hash, display_name, role_id) VALUES (?, ?, ?, ?)')
        .run('rev27-owner', 'fixture-hash', 'Rev27 Owner', roleId).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO aero_movement_snapshots (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at) VALUES ('android_read_attempt', 'snap-27', ?, '2026-12-29', '[\"E\"]', 3, 0, '2026-12-29T10:00:00.000Z')",
    ).run(userId);
    db.prepare(
      "INSERT INTO aero_dispatch_units (attempt_id, unit_index, kind, source, user_id, movement_date, side, product_code, quantity, status, armed_at, created_at, updated_at) VALUES ('unit-27', 0, 'massas', 'android_claim', ?, '2026-12-29', 'E', '1047', 10, 'uncertain', '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z')",
    ).run(userId);

    assert.equal(readSchemaReport(db).version, 26);
    const result = migrateDatabase(db);
    assert.equal(result.outcome, 'migrated', JSON.stringify(result));
    assert.equal(SCHEMA_VERSION, 27);
    assert.equal(db.pragma('user_version', { simple: true }), 27);
    assert.equal(readSchemaReport(db).verdict, 'current');

    // Las filas sobreviven con su autor intacto.
    assert.deepEqual(db.prepare('SELECT user_id, saved_count FROM aero_movement_snapshots').all(), [
      { user_id: userId, saved_count: 3 },
    ]);
    assert.deepEqual(db.prepare('SELECT user_id, status FROM aero_dispatch_units').all(), [
      { user_id: userId, status: 'uncertain' },
    ]);

    // user_id ya admite NULL en ambas tablas.
    for (const table of ['aero_movement_snapshots', 'aero_dispatch_units']) {
      const column = (db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string; notnull: number }>).find(
        (candidate) => candidate.name === 'user_id',
      );
      assert.equal(column?.notnull, 0, table);
    }
    db.prepare('UPDATE aero_movement_snapshots SET user_id = NULL').run();
    db.prepare('UPDATE aero_dispatch_units SET user_id = NULL').run();

    // La forma final es exactamente la de una instalación nueva.
    assert.deepEqual(schemaShapeIssues(observeSchemaShape(db), expectedSchemaShape()), []);
    assert.equal(migrateDatabase(db).outcome, 'already-current');
    db.close();
  });
});
