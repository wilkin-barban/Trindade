import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';

import { buildTestApp, type TestFixtures } from '../../test-helper.js';

/**
 * Matriz de exclusión de motoristas (regla de Wilkin, 30/12/2026): un fletero lo excluye
 * cualquier rol que opera el panel; uno de la casa, solo un Administrador
 * (`DRIVER_CASA_ADMIN_ONLY`); los cronogramas son historia y bloquean con
 * `DRIVER_HAS_HISTORY` y conteos exactos, en la misma forma que `USER_HAS_HISTORY`.
 */
describe('Admin driver deletion (role rule + history)', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let fixtures: TestFixtures;
  let adminToken: string;
  let workerToken: string;
  let seq = 0;

  before(async () => {
    const result = await buildTestApp();
    app = result.app;
    db = result.db;
    fixtures = result.fixtures;
    const login = async (username: string, password: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username, password },
      });
      return JSON.parse(res.body).token as string;
    };
    adminToken = await login(fixtures.admin.username, fixtures.admin.password);
    workerToken = await login(fixtures.worker.username, fixtures.worker.password);
  });

  after(async () => {
    await app.close();
    db.close();
  });

  function createDriver(driverType: 'casa' | 'fletero'): number {
    seq += 1;
    const result = db
      .prepare('INSERT INTO drivers (name, driver_type, is_active) VALUES (?, ?, 1)')
      .run('Motorista ' + seq + '-' + randomUUID(), driverType);
    return Number(result.lastInsertRowid);
  }

  function seedSchedule(driverId: number, driverType: 'casa' | 'fletero'): void {
    seq += 1;
    db.prepare(
      'INSERT INTO loading_schedules (schedule_date, time_slot, driver_id, driver_type, user_id) VALUES (?, ?, ?, ?, ?)',
    ).run('2031-03-' + String((seq % 27) + 1).padStart(2, '0'), '0' + (seq % 9) + ':00', driverId, driverType, fixtures.admin.id);
  }

  const deleteDriver = (id: number, token: string) =>
    app.inject({
      method: 'DELETE',
      url: '/api/admin/drivers/' + id,
      headers: { authorization: 'Bearer ' + token },
    });

  const driverExists = (id: number) =>
    db.prepare('SELECT id FROM drivers WHERE id = ?').get(id) !== undefined;

  it('unauthenticated delete returns 401', async () => {
    const id = createDriver('fletero');
    const res = await app.inject({ method: 'DELETE', url: '/api/admin/drivers/' + id });
    assert.strictEqual(res.statusCode, 401);
    assert.ok(driverExists(id));
  });

  it('worker deletes a fletero without history', async () => {
    const id = createDriver('fletero');
    const res = await deleteDriver(id, workerToken);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(driverExists(id), false);
  });

  it('admin deletes a fletero without history', async () => {
    const id = createDriver('fletero');
    const res = await deleteDriver(id, adminToken);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(driverExists(id), false);
  });

  it('worker cannot delete a casa driver: 403 DRIVER_CASA_ADMIN_ONLY', async () => {
    const id = createDriver('casa');
    const res = await deleteDriver(id, workerToken);
    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.body) as { code?: string };
    assert.strictEqual(body.code, 'DRIVER_CASA_ADMIN_ONLY');
    assert.ok(driverExists(id));
  });

  it('admin deletes a casa driver without history', async () => {
    const id = createDriver('casa');
    const res = await deleteDriver(id, adminToken);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(driverExists(id), false);
  });

  it('fletero with schedules is blocked with exact counts (admin)', async () => {
    const id = createDriver('fletero');
    seedSchedule(id, 'fletero');
    seedSchedule(id, 'fletero');
    const res = await deleteDriver(id, adminToken);
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body) as { code?: string; history_counts?: unknown };
    assert.strictEqual(body.code, 'DRIVER_HAS_HISTORY');
    assert.deepEqual(body.history_counts, { loading_schedules: 2, total: 2 });
    assert.ok(driverExists(id));
  });

  it('fletero with schedules is blocked with exact counts (worker)', async () => {
    const id = createDriver('fletero');
    seedSchedule(id, 'fletero');
    const res = await deleteDriver(id, workerToken);
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body) as { code?: string; history_counts?: unknown };
    assert.strictEqual(body.code, 'DRIVER_HAS_HISTORY');
    assert.deepEqual(body.history_counts, { loading_schedules: 1, total: 1 });
    assert.ok(driverExists(id));
  });

  it('casa with schedules is blocked with exact counts (admin)', async () => {
    const id = createDriver('casa');
    seedSchedule(id, 'casa');
    const res = await deleteDriver(id, adminToken);
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body) as { code?: string; history_counts?: unknown };
    assert.strictEqual(body.code, 'DRIVER_HAS_HISTORY');
    assert.deepEqual(body.history_counts, { loading_schedules: 1, total: 1 });
    assert.ok(driverExists(id));
  });

  it('casa with schedules by worker hits the role rule first: 403', async () => {
    const id = createDriver('casa');
    seedSchedule(id, 'casa');
    const res = await deleteDriver(id, workerToken);
    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.body) as { code?: string };
    assert.strictEqual(body.code, 'DRIVER_CASA_ADMIN_ONLY');
    assert.ok(driverExists(id));
  });

  it('nonexistent driver returns 404 for both roles', async () => {
    assert.strictEqual((await deleteDriver(987654, adminToken)).statusCode, 404);
    assert.strictEqual((await deleteDriver(987654, workerToken)).statusCode, 404);
  });

  it('driver list exposes has_history and history_counts', async () => {
    const withHistory = createDriver('fletero');
    seedSchedule(withHistory, 'fletero');
    const clean = createDriver('fletero');
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/drivers',
      headers: { authorization: 'Bearer ' + adminToken },
    });
    assert.strictEqual(res.statusCode, 200);
    const drivers = (JSON.parse(res.body) as { drivers: any[] }).drivers;
    const a = drivers.find((d) => d.id === withHistory);
    const b = drivers.find((d) => d.id === clean);
    assert.equal(a.has_history, true);
    assert.deepEqual(a.history_counts, { loading_schedules: 1, total: 1 });
    assert.equal(b.has_history, false);
    assert.deepEqual(b.history_counts, { loading_schedules: 0, total: 0 });
  });
});
