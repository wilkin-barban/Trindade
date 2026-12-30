import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';

import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { massasLaunchDayView } from '../massas/massas.service.js';
import { salidaReportDayView } from '../reports/salida-report.service.js';
import { listReports } from '../reports/reports.query.service.js';

/**
 * Exclusión definitiva con anonimización (PR4): solo trabajadores
 * desactivados; la cuenta desaparece y la historia queda intacta con la
 * autoría en la instantánea del nombre (`user_name_snapshot`, `user_id`
 * NULL, revisión 30).
 */
describe('Admin user definitive deletion (anonymization)', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let fixtures: TestFixtures;
  let adminToken: string;
  let seq = 0;

  before(async () => {
    const result = await buildTestApp();
    app = result.app;
    db = result.db;
    fixtures = result.fixtures;
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: fixtures.admin.username, password: fixtures.admin.password },
    });
    adminToken = JSON.parse(res.body).token;
  });

  after(async () => {
    await app.close();
    db.close();
  });

  function createTarget(isActive: 0 | 1): { id: number; displayName: string } {
    seq += 1;
    const username = 'definitive-' + seq + '-' + randomUUID();
    const displayName = 'Trabajador Definitivo ' + seq;
    const result = db
      .prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, 2, ?)')
      .run(username, bcrypt.hashSync(randomUUID(), 4), displayName, isActive);
    return { id: Number(result.lastInsertRowid), displayName };
  }

  const deleteDefinitive = (id: number) =>
    app.inject({
      method: 'DELETE',
      url: '/api/admin/users/' + id + '/definitive',
      headers: { authorization: 'Bearer ' + adminToken },
    });

  const userExists = (id: number) =>
    db.prepare('SELECT id FROM users WHERE id = ?').get(id) !== undefined;

  function seedReport(userId: number): number {
    seq += 1;
    const result = db
      .prepare("INSERT INTO reports (user_id, turno, report_date, notes) VALUES (?, 'tarde', ?, 'nota')")
      .run(userId, '2026-10-' + String(10 + (seq % 18)).padStart(2, '0'));
    return Number(result.lastInsertRowid);
  }

  function seedMassaLaunch(userId: number): number {
    seq += 1;
    const result = db
      .prepare(
        "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at) VALUES ('2026-12-28', '1047', 3, ?, ?, '2026-12-28T10:00:00.000Z', '2026-12-28T10:00:00.000Z')",
      )
      .run(userId, 990000 + seq);
    return Number(result.lastInsertRowid);
  }

  function seedSalidaMovement(userId: number): number {
    const result = db
      .prepare(
        "INSERT INTO salida_movements (movement_date, user_id, created_at, erp_status, erp_message, erp_sent_at) VALUES ('2026-12-28', ?, '2026-12-28T10:00:00.000Z', 'sent', 'ok', '2026-12-28T10:05:00.000Z')",
      )
      .run(userId);
    const movementId = Number(result.lastInsertRowid);
    db.prepare(
      "INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position) VALUES (?, '1673', 'GORDURA VEGETAL', 'materia-prima', 5, 0)",
    ).run(movementId);
    return movementId;
  }

  it('activo con historia → 400 USER_MUST_BE_DEACTIVATED y nada cambia', async () => {
    const target = createTarget(1);
    const reportId = seedReport(target.id);
    seedMassaLaunch(target.id);

    const res = await deleteDefinitive(target.id);
    assert.equal(res.statusCode, 400, res.body);
    const body = JSON.parse(res.body) as { code?: string; error?: string };
    assert.equal(body.code, 'USER_MUST_BE_DEACTIVATED');
    assert.ok(body.error && body.error.length > 0);

    assert.equal(userExists(target.id), true);
    const report = db.prepare('SELECT user_id, user_name_snapshot FROM reports WHERE id = ?').get(reportId) as {
      user_id: number | null;
      user_name_snapshot: string | null;
    };
    assert.equal(report.user_id, target.id);
    assert.equal(report.user_name_snapshot, null);
  });

  it('desactivado con historia → 200, cuenta desaparecida e historia idéntica con autoría en instantánea', async () => {
    const target = createTarget(0);
    const reportId = seedReport(target.id);
    const launchId = seedMassaLaunch(target.id);
    const movementId = seedSalidaMovement(target.id);

    const beforeReport = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId) as Record<string, unknown>;
    const beforeLaunch = db.prepare('SELECT * FROM massa_launches WHERE id = ?').get(launchId) as Record<string, unknown>;
    const beforeMovement = db.prepare('SELECT * FROM salida_movements WHERE id = ?').get(movementId) as Record<string, unknown>;

    const res = await deleteDefinitive(target.id);
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { success?: boolean; history_counts?: unknown };
    assert.equal(body.success, true);
    assert.deepEqual(body.history_counts, { reports: 1, massa_launches: 1, salida_movements: 1, total: 3 });

    assert.equal(userExists(target.id), false);

    const afterReport = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId) as Record<string, unknown>;
    const afterLaunch = db.prepare('SELECT * FROM massa_launches WHERE id = ?').get(launchId) as Record<string, unknown>;
    const afterMovement = db.prepare('SELECT * FROM salida_movements WHERE id = ?').get(movementId) as Record<string, unknown>;

    for (const [beforeRow, afterRow] of [
      [beforeReport, afterReport],
      [beforeLaunch, afterLaunch],
      [beforeMovement, afterMovement],
    ] as const) {
      assert.equal(afterRow.user_id, null);
      assert.equal(afterRow.user_name_snapshot, target.displayName);
      for (const key of Object.keys(beforeRow)) {
        if (key === 'user_id' || key === 'user_name_snapshot') continue;
        assert.deepEqual(afterRow[key], beforeRow[key], `la columna ${key} no debe cambiar`);
      }
    }
    // El asiento ERP del lanzamiento y el estado ERP de la salida sobreviven.
    assert.equal(afterLaunch.ent_lan, beforeLaunch.ent_lan);
    assert.equal(afterMovement.erp_status, 'sent');

    // Auditoría: a nombre del administrador, con el detalle de la definitiva.
    const audit = db
      .prepare(
        "SELECT user_id, action, entity_type, entity_id, details FROM audit_logs WHERE entity_type = 'user' AND entity_id = ? ORDER BY id DESC",
      )
      .get(target.id) as {
      user_id: number;
      action: string;
      entity_type: string;
      entity_id: number;
      details: string;
    } | undefined;
    assert.ok(audit, 'debe quedar registro de auditoría');
    assert.equal(audit.user_id, fixtures.admin.id);
    assert.equal(audit.action, 'delete');
    const details = JSON.parse(audit.details) as Record<string, unknown>;
    assert.equal(details.definitive, true);
    assert.equal(details.removed_user_name, target.displayName);
    assert.deepEqual(details.history_counts, { reports: 1, massa_launches: 1, salida_movements: 1, total: 3 });

    // Presentación: los listados siguen devolviendo las filas con el nombre
    // de la instantánea y el user_id a null.
    const day = massasLaunchDayView(db, '2026-12-28');
    const launch = day.launches.find((candidate) => candidate.id === launchId);
    assert.ok(launch, 'el lanzamiento sigue en el listado de massas');
    assert.equal(launch.user_id, null);
    assert.equal(launch.display_name, target.displayName);
    assert.equal(launch.username, target.displayName);

    const salidaDay = salidaReportDayView(db, '2026-12-28');
    const operator = salidaDay.operators.find((candidate) => candidate.name === target.displayName);
    assert.ok(operator, 'la salida sigue en el reporte del día con el nombre de la instantánea');
    assert.equal(operator.units, 5);
  });

  it('desactivado sin historia → 200 por la vía definitiva, con conteos a cero', async () => {
    const target = createTarget(0);
    const res = await deleteDefinitive(target.id);
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { success?: boolean; history_counts?: unknown };
    assert.equal(body.success, true);
    assert.deepEqual(body.history_counts, { reports: 0, massa_launches: 0, salida_movements: 0, total: 0 });
    assert.equal(userExists(target.id), false);
  });

  it('usuario inexistente → 404', async () => {
    const res = await deleteDefinitive(99999999);
    assert.equal(res.statusCode, 404, res.body);
  });

  it('autoexclusión definitiva → 403', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/admin/users/' + fixtures.admin.id + '/definitive',
      headers: { authorization: 'Bearer ' + adminToken },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(userExists(fixtures.admin.id), true);
  });

  it('el listado de reports presenta la fila anonimizada con la instantánea', async () => {
    const target = createTarget(0);
    const reportId = seedReport(target.id);
    const res = await deleteDefinitive(target.id);
    assert.equal(res.statusCode, 200, res.body);

    const items = listReports(db, { period: 'custom', from: '2026-10-01', to: '2026-10-31' });
    const item = items.find((candidate) => candidate.id === reportId);
    assert.ok(item, 'el report sigue en el listado');
    assert.equal(item.user.id, null);
    assert.equal(item.user.display_name, target.displayName);
  });
});
