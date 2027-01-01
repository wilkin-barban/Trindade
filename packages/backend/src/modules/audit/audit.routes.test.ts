import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';

import { buildAuditTestApp, type TestFixtures } from './audit-test-helper.js';

async function loginAs(
  app: FastifyInstance,
  username: string,
  password: string
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
  });
  return JSON.parse(res.body).token;
}

describe('Audit Routes', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let adminToken: string;
  let workerToken: string;
  let fixtures: TestFixtures;

  before(async () => {
    const result = await buildAuditTestApp();
    app = result.app;
    db = result.db;
    fixtures = result.fixtures;
    adminToken = await loginAs(app, fixtures.admin.username, fixtures.admin.password);
    workerToken = await loginAs(app, fixtures.worker.username, fixtures.worker.password);
  });

  after(async () => {
    await app.close();
    db.close();
  });

  // ============================================================
  // Authentication & Authorization
  // ============================================================

  it('unauthenticated requests return 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit',
    });
    assert.strictEqual(res.statusCode, 401);
  });

  it('non-admin (worker) requests return 403', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${workerToken}` },
    });
    assert.strictEqual(res.statusCode, 403);
  });

  it('admin requests succeed with 200', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.logs), 'logs should be an array');
    assert.ok(typeof body.total === 'number', 'total should be a number');
    assert.strictEqual(body.page, 1);
    assert.ok(body.totalPages >= 1);
  });

  // ============================================================
  // Audit log content — login event is recorded
  // ============================================================

  it('logs contain login events after admin login', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?limit=50',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);

    // Find a login event for user_id 1 (admin)
    const loginLogs = body.logs.filter(
      (l: any) => l.action === 'login' && l.user_id === 1
    );
    assert.ok(loginLogs.length >= 1, 'should have at least one login log');
    assert.strictEqual(loginLogs[0].entity_type, 'auth');
  });

  it('logout endpoint records an audit log entry', async () => {
    // Login as worker to get a fresh token
    const workerTok = await loginAs(app, fixtures.worker.username, fixtures.worker.password);

    // Call logout
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${workerTok}` },
    });
    assert.strictEqual(logoutRes.statusCode, 200);

    // Check audit log (login as admin to query)
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/audit?action=logout&entityType=auth&limit=50`,
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    const found = body.logs.find(
      (l: any) => l.action === 'logout' && l.entity_type === 'auth'
    );
    assert.ok(found, 'should find audit entry for logout');
  });

  // ============================================================
  // Pagination
  // ============================================================

  it('pagination — page 1 with limit=1 returns 1 log', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?page=1&limit=1',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.logs.length, 1);
    assert.strictEqual(body.limit, 1);
    assert.strictEqual(body.page, 1);
    assert.ok(body.total >= 1);
    assert.ok(body.totalPages >= 1);
  });

  it('pagination — page beyond range returns empty array', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?page=9999',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.logs.length, 0);
    assert.strictEqual(body.page, 9999);
  });

  // ============================================================
  // Filters
  // ============================================================

  it('filters by entityType', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?entityType=auth',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    for (const log of body.logs) {
      assert.strictEqual(log.entity_type, 'auth');
    }
  });

  it('filters by action', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?action=login',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    for (const log of body.logs) {
      assert.strictEqual(log.action, 'login');
    }
  });

  // ============================================================
  // Validation
  // ============================================================

  it('returns 400 for invalid page parameter', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?page=invalid',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(res.statusCode, 400);
  });

  // ============================================================
  // Date range filters — full São Paulo days over UTC created_at
  // ============================================================

  it('filters created_at by full São Paulo days inclusively', async () => {
    const userId = fixtures.admin.id;
    const action = 'boundary_check_date';
    const entityType = 'boundary_entity_date';
    db.prepare('DELETE FROM audit_logs WHERE action = ?').run(action);

    // 2026-12-30 02:59:59 UTC is 2026-12-29 23:59:59 in São Paulo.
    insertAuditRow(db, { userId, action, entityType, createdAt: '2026-12-30 02:59:59' });
    // 2026-12-30 03:00:00 UTC is 2026-12-30 00:00:00 in São Paulo.
    insertAuditRow(db, { userId, action, entityType, createdAt: '2026-12-30 03:00:00' });
    // 2026-12-31 02:30:00 UTC is 2026-12-30 23:30:00 in São Paulo.
    insertAuditRow(db, { userId, action, entityType, createdAt: '2026-12-31 02:30:00' });
    // 2026-12-31 03:00:00 UTC is 2026-12-31 00:00:00 in São Paulo.
    insertAuditRow(db, { userId, action, entityType, createdAt: '2026-12-31 03:00:00' });

    const res = await app.inject({
      method: 'GET',
      url:
        `/api/admin/audit?action=${action}&entityType=${entityType}` +
        '&from=2026-12-30&to=2026-12-30',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.deepStrictEqual(
      body.logs.map((log: any) => log.created_at).sort(),
      ['2026-12-30 03:00:00', '2026-12-31 02:30:00'],
      'the day must include both São Paulo midnights edges and exclude the adjacent days',
    );
    assert.strictEqual(body.total, 2);
  });

  it('applies from and to independently and keeps pagination and filters', async () => {
    const userId = fixtures.admin.id;
    const action = 'boundary_check_date';
    const entityType = 'boundary_entity_date';

    const fromOnly = await app.inject({
      method: 'GET',
      url: `/api/admin/audit?action=${action}&entityType=${entityType}&from=2026-12-31`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(fromOnly.statusCode, 200, fromOnly.body);
    assert.deepStrictEqual(
      JSON.parse(fromOnly.body).logs.map((log: any) => log.created_at),
      ['2026-12-31 03:00:00'],
      'from=2026-12-31 must start at 2026-12-31 00:00 São Paulo and exclude the previous São Paulo day',
    );

    const toOnly = await app.inject({
      method: 'GET',
      url: `/api/admin/audit?action=${action}&entityType=${entityType}&to=2026-12-30`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(toOnly.statusCode, 200, toOnly.body);
    assert.deepStrictEqual(
      JSON.parse(toOnly.body).logs.map((log: any) => log.created_at).sort(),
      ['2026-12-30 02:59:59', '2026-12-30 03:00:00', '2026-12-31 02:30:00'],
      'to=2026-12-30 must end at 2026-12-31 00:00 São Paulo',
    );

    const paged = await app.inject({
      method: 'GET',
      url:
        `/api/admin/audit?action=${action}&entityType=${entityType}` +
        '&from=2026-12-30&to=2026-12-31&page=1&limit=2',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(paged.statusCode, 200, paged.body);
    const pagedBody = JSON.parse(paged.body);
    assert.strictEqual(pagedBody.total, 3);
    assert.strictEqual(pagedBody.page, 1);
    assert.strictEqual(pagedBody.limit, 2);
    assert.strictEqual(pagedBody.totalPages, 2);
    assert.deepStrictEqual(
      pagedBody.logs.map((log: any) => log.created_at),
      ['2026-12-31 03:00:00', '2026-12-31 02:30:00'],
    );
  });

  it('returns 400 for malformed or impossible from/to dates', async () => {
    for (const query of [
      'from=30-12-2026',
      'to=2026-12-32',
      'from=2026-13-01',
      'to=2026-02-30',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/admin/audit?${query}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(res.statusCode, 400, `${query}: ${res.body}`);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.error, 'Invalid query parameters');
      assert.ok(body.details, 'validation details should be present');
    }
  });

  it('returns 400 when from is after to', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?from=2026-12-31&to=2026-12-30',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(res.statusCode, 400, res.body);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'Invalid query parameters');
    assert.ok(body.details, 'validation details should be present');
  });

  // ============================================================
  // Filter options (admin-only)
  // ============================================================

  it('unauthenticated audit options requests return 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit/options',
    });
    assert.strictEqual(res.statusCode, 401);
  });

  it('non-admin (worker) audit options requests return 403', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit/options',
      headers: { authorization: `Bearer ${workerToken}` },
    });
    assert.strictEqual(res.statusCode, 403);
  });

  it('returns sorted distinct actions and entity types read from audit_logs', async () => {
    const userId = fixtures.admin.id;
    const rows = [
      { action: 'erp_lock_override', entity: 'salida_movement_probe' },
      { action: 'erp_vault_credential_sync', entity: 'aero_vault_probe' },
      { action: 'aero_vault', entity: 'photo_probe' },
      { action: 'salida_movement', entity: 'refresh_probe' },
      { action: 'photo', entity: 'auth_probe' },
      { action: 'refresh', entity: 'photo_probe' },
      { action: 'custom_probe_action', entity: 'custom_probe_entity' },
      { action: 'custom_probe_action', entity: 'custom_probe_entity' },
    ];
    for (const row of rows) {
      insertAuditRow(db, {
        userId,
        action: row.action,
        entityType: row.entity,
        createdAt: '2026-12-30 12:00:00',
      });
    }

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/audit/options',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.deepStrictEqual(Object.keys(body).sort(), ['actions', 'entityTypes']);
    assert.ok(Array.isArray(body.actions));
    assert.ok(Array.isArray(body.entityTypes));
    assert.deepStrictEqual(body.actions, [...body.actions].sort());
    assert.deepStrictEqual(body.entityTypes, [...body.entityTypes].sort());
    assert.strictEqual(new Set(body.actions).size, body.actions.length);
    assert.strictEqual(new Set(body.entityTypes).size, body.entityTypes.length);

    for (const action of ['erp_lock_override', 'erp_vault_credential_sync', 'aero_vault', 'salida_movement', 'photo', 'refresh', 'custom_probe_action']) {
      assert.ok(body.actions.includes(action), `missing action ${action}`);
    }
    assert.ok(body.entityTypes.includes('custom_probe_entity'));

    const dbActions = (db.prepare('SELECT DISTINCT action FROM audit_logs').all() as { action: string }[])
      .map((row) => row.action)
      .sort();
    const dbEntityTypes = (db.prepare('SELECT DISTINCT entity_type FROM audit_logs').all() as { entity_type: string }[])
      .map((row) => row.entity_type)
      .sort();
    assert.deepStrictEqual(body.actions, dbActions);
    assert.deepStrictEqual(body.entityTypes, dbEntityTypes);
  });
});

function insertAuditRow(
  db: Database.Database,
  row: { userId: number; action: string; entityType: string; createdAt: string },
): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, ip_address, details, created_at)
     VALUES (?, ?, ?, NULL, NULL, NULL, ?)`,
  ).run(row.userId, row.action, row.entityType, row.createdAt);
}
