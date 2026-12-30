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
 * Forma de la revisión 27 de las tres tablas de historia: idéntica a la de
 * `schema.sql` salvo el `NOT NULL` de `user_id` y la ausencia de
 * `user_name_snapshot`, que es lo que la 30 cambia.
 */
function makeRevisionTwentySevenShape(db: Database.Database): void {
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE reports');
  db.exec('DROP TABLE massa_launches');
  db.exec('DROP TABLE salida_movements');
  db.exec(`CREATE TABLE reports (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    turno           TEXT    NOT NULL CHECK(turno IN ('tarde','noite')),
    report_date     TEXT    NOT NULL,
    notes           TEXT,
    is_editable     INTEGER NOT NULL DEFAULT 1,
    is_active       INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX idx_reports_date ON reports(report_date)');
  db.exec('CREATE INDEX idx_reports_user ON reports(user_id)');
  db.exec('CREATE INDEX idx_reports_turno ON reports(turno)');
  db.exec('CREATE UNIQUE INDEX uq_reports_active_date_turno ON reports(report_date, turno) WHERE is_active = 1');
  db.exec(`CREATE TABLE massa_launches (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    launch_date     TEXT NOT NULL,
    product_code    TEXT NOT NULL,
    boxes           INTEGER NOT NULL,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    ent_lan         INTEGER DEFAULT NULL
  )`);
  db.exec('CREATE INDEX idx_massa_launches_date ON massa_launches(launch_date)');
  db.exec('CREATE UNIQUE INDEX uq_massa_launches_ent_lan ON massa_launches(ent_lan) WHERE ent_lan IS NOT NULL');
  db.exec(`CREATE TABLE salida_movements (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    movement_date TEXT    NOT NULL,
    user_id       INTEGER NOT NULL REFERENCES users(id),
    created_at    TEXT    NOT NULL,
    erp_status    TEXT NULL,
    erp_message   TEXT NULL,
    erp_sent_at   TEXT NULL
  )`);
  db.exec('CREATE INDEX idx_salida_movements_date ON salida_movements(movement_date)');
  db.pragma('user_version = 27');
  db.pragma('foreign_keys = ON');
}

describe('revisión 30 (user_id nullable + user_name_snapshot en la historia)', () => {
  it('migra una base en 27 conservando todas las filas y la forma final coincide con schema.sql', () => {
    const db = new Database(':memory:');
    db.exec(schema);
    db.exec(seed);
    makeRevisionTwentySevenShape(db);

    const roleId = db.prepare("SELECT id FROM roles WHERE name = 'Trabalhador'").pluck().get() as number;
    const userId = Number(
      db
        .prepare('INSERT INTO users (username, password_hash, display_name, role_id) VALUES (?, ?, ?, ?)')
        .run('rev28-owner', 'fixture-hash', 'Rev28 Owner', roleId).lastInsertRowid,
    );
    db.prepare("INSERT INTO reports (user_id, turno, report_date, notes) VALUES (?, 'tarde', '2026-12-20', 'nota')").run(userId);
    db.prepare(
      "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at) VALUES ('2026-12-20', '1047', 4, ?, 12345, '2026-12-20T10:00:00.000Z', '2026-12-20T10:00:00.000Z')",
    ).run(userId);
    db.prepare(
      "INSERT INTO salida_movements (movement_date, user_id, created_at, erp_status) VALUES ('2026-12-20', ?, '2026-12-20T10:00:00.000Z', 'sent')",
    ).run(userId);

    assert.equal(readSchemaReport(db).version, 27);
    const result = migrateDatabase(db);
    assert.equal(result.outcome, 'migrated', JSON.stringify(result));
    assert.equal(SCHEMA_VERSION, 30);
    assert.equal(db.pragma('user_version', { simple: true }), 30);
    assert.equal(readSchemaReport(db).verdict, 'current');

    // Las filas sobreviven intactas, con su autor y sin instantánea todavía.
    assert.deepEqual(db.prepare('SELECT user_id, user_name_snapshot, turno, report_date FROM reports').all(), [
      { user_id: userId, user_name_snapshot: null, turno: 'tarde', report_date: '2026-12-20' },
    ]);
    assert.deepEqual(db.prepare('SELECT user_id, user_name_snapshot, boxes, ent_lan FROM massa_launches').all(), [
      { user_id: userId, user_name_snapshot: null, boxes: 4, ent_lan: 12345 },
    ]);
    assert.deepEqual(db.prepare('SELECT user_id, user_name_snapshot, erp_status FROM salida_movements').all(), [
      { user_id: userId, user_name_snapshot: null, erp_status: 'sent' },
    ]);

    // user_id ya admite NULL y la instantánea se puede escribir en las tres.
    for (const table of ['reports', 'massa_launches', 'salida_movements']) {
      const columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string; notnull: number }>;
      assert.equal(columns.find((candidate) => candidate.name === 'user_id')?.notnull, 0, table);
      assert.ok(columns.some((candidate) => candidate.name === 'user_name_snapshot'), table);
      db.prepare(`UPDATE ${table} SET user_name_snapshot = 'Rev28 Owner', user_id = NULL`).run();
      assert.deepEqual(db.prepare(`SELECT user_id, user_name_snapshot FROM ${table}`).all(), [
        { user_id: null, user_name_snapshot: 'Rev28 Owner' },
      ]);
    }

    // Los índices únicos parciales siguen en pie tras la rebuild.
    const indexNames = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    for (const index of ['uq_reports_active_date_turno', 'uq_massa_launches_ent_lan', 'idx_salida_movements_date']) {
      assert.ok(indexNames.includes(index), index);
    }

    // La forma final es exactamente la de una instalación nueva.
    assert.deepEqual(schemaShapeIssues(observeSchemaShape(db), expectedSchemaShape()), []);
    assert.equal(migrateDatabase(db).outcome, 'already-current');
    db.close();
  });
});
