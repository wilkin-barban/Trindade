import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { migrateDatabase } from './db/migrations.js';
import { SCHEMA_VERSION, readSchemaReport } from './db/schema-version.js';
import { activateReport } from './modules/reports/reports.lifecycle.service.js';

const schema = readFileSync(join(import.meta.dirname, 'db/schema.sql'), 'utf8');
const seed = readFileSync(join(import.meta.dirname, 'db/seed.sql'), 'utf8');

function freshDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(schema);
  db.exec(seed);
  db.pragma(`user_version = ${SCHEMA_VERSION}`);
  return db;
}

function insertUser(db: Database.Database): number {
  return Number(
    db
      .prepare("INSERT INTO users (username, password_hash, display_name, role_id) VALUES ('phase4', 'hash', 'Phase 4', 1)")
      .run().lastInsertRowid,
  );
}

describe('Fase 4: forma real del esquema', () => {
  it('una base fresca es current sin deriva de forma', () => {
    const db = freshDb();
    const report = readSchemaReport(db);
    assert.equal(report.verdict, 'current', report.summary);
    assert.deepEqual(report.shapeIssues, []);
    assert.deepEqual(report.foreignKeyViolations, []);
    db.close();
  });

  it('una columna ausente ya no pasa por current aunque la tabla exista', () => {
    const db = freshDb();
    db.exec('ALTER TABLE drivers DROP COLUMN phone');
    const report = readSchemaReport(db);
    assert.equal(report.verdict, 'incompatible');
    assert.ok(report.shapeIssues.some((issue) => issue.includes('missing column drivers.phone')), report.summary);
    db.close();
  });

  it('un índice ausente o alterado es deriva incompatible', () => {
    const db = freshDb();
    db.exec('DROP INDEX idx_reports_date');
    const report = readSchemaReport(db);
    assert.equal(report.verdict, 'incompatible');
    assert.ok(report.shapeIssues.some((issue) => issue.includes('missing index idx_reports_date')), report.summary);
    db.close();
  });

  it('una fila que viola una FK es incompatible aunque la forma coincida', () => {
    const db = freshDb();
    db.pragma('foreign_keys = OFF');
    db.prepare(
      "INSERT INTO reports (user_id, turno, report_date) VALUES (999999, 'tarde', '2026-12-16')",
    ).run();
    db.pragma('foreign_keys = ON');
    const report = readSchemaReport(db);
    assert.equal(report.verdict, 'incompatible');
    assert.equal(report.foreignKeyViolations.length, 1);
    assert.match(report.summary, /foreign key violations/);
    db.close();
  });

  it('migrar desde 21 crea el índice único parcial y llega a 22', () => {
    const db = freshDb();
    db.exec('DROP INDEX uq_reports_active_date_turno');
    db.pragma('user_version = 21');
    const result = migrateDatabase(db);
    assert.equal(result.outcome, 'migrated', JSON.stringify(result));
    assert.equal(db.pragma('user_version', { simple: true }), 25);
    assert.equal(readSchemaReport(db).verdict, 'current');
    assert.equal(migrateDatabase(db).outcome, 'already-current');
    db.close();
  });

  it('duplicados activos previos rechazan la migración sin borrar ni desactivar nada', () => {
    const db = freshDb();
    const userId = insertUser(db);
    db.exec('DROP INDEX uq_reports_active_date_turno');
    const insert = db.prepare(
      "INSERT INTO reports (user_id, turno, report_date, is_active) VALUES (?, 'tarde', '2026-12-16', 1)",
    );
    const first = Number(insert.run(userId).lastInsertRowid);
    const second = Number(insert.run(userId).lastInsertRowid);
    db.pragma('user_version = 21');

    const result = migrateDatabase(db);
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    if (result.outcome === 'refused') assert.match(result.reason, /2026-12-16\/tarde/);
    assert.equal(db.pragma('user_version', { simple: true }), 21);
    const rows = db.prepare('SELECT id, is_active FROM reports ORDER BY id').all() as Array<{
      id: number;
      is_active: number;
    }>;
    assert.deepEqual(rows, [
      { id: first, is_active: 1 },
      { id: second, is_active: 1 },
    ]);
    db.close();
  });

  it('el índice permite historia inactiva repetida y rechaza el segundo activo', () => {
    const db = freshDb();
    const userId = insertUser(db);
    const insert = db.prepare(
      'INSERT INTO reports (user_id, turno, report_date, is_active) VALUES (?, ?, ?, ?)',
    );
    insert.run(userId, 'tarde', '2026-12-16', 1);
    insert.run(userId, 'tarde', '2026-12-16', 0);
    insert.run(userId, 'tarde', '2026-12-16', 0);
    insert.run(userId, 'noite', '2026-12-16', 1);
    assert.throws(() => insert.run(userId, 'tarde', '2026-12-16', 1), /UNIQUE constraint failed: reports\.report_date, reports\.turno/);
    db.close();
  });

  it('reactivar hacia un turno ya activo se rechaza y queda inactivo', () => {
    const db = freshDb();
    const userId = insertUser(db);
    const insert = db.prepare(
      "INSERT INTO reports (user_id, turno, report_date, is_active) VALUES (?, 'tarde', '2026-12-16', ?)",
    );
    insert.run(userId, 1);
    const inactive = Number(insert.run(userId, 0).lastInsertRowid);
    assert.equal(activateReport(db, inactive), 'duplicate-active');
    assert.equal(
      db.prepare('SELECT is_active FROM reports WHERE id = ?').pluck().get(inactive),
      0,
    );
    db.close();
  });
});
