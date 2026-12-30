import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';

import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { purgeEphemeralUserData } from './ephemeral-purge.service.js';

/**
 * Matriz de exclusión de trabajadores (PR1): las referencias efímeras no
 * bloquean, la historia operativa bloquea con `USER_HAS_HISTORY` y conteos
 * exactos, y la procedencia del espejo se conserva con el autor anulado.
 */
describe('Admin user deletion (history vs ephemeral)', () => {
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

  function createTarget(): number {
    seq += 1;
    const username = 'target-' + seq + '-' + randomUUID();
    const result = db
      .prepare('INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, 2, 1)')
      .run(username, bcrypt.hashSync(randomUUID(), 4), username);
    return Number(result.lastInsertRowid);
  }

  const deleteUser = (id: number) =>
    app.inject({
      method: 'DELETE',
      url: '/api/admin/users/' + id,
      headers: { authorization: 'Bearer ' + adminToken },
    });

  const userExists = (id: number) =>
    db.prepare('SELECT id FROM users WHERE id = ?').get(id) !== undefined;

  const countWhere = (sql: string, param: number) =>
    (db.prepare(sql).get(param) as { n: number }).n;

  // ---- Semillas efímeras (cada una referencia al objetivo, sin historia) ----

  function seedNotification(userId: number): void {
    db.prepare(
      "INSERT INTO user_notifications (user_id, type, severity, title, body, source_key, created_at) VALUES (?, 'dispatch_failed', 'alert', 't', 'b', ?, '2026-12-29T10:00:00.000Z')",
    ).run(userId, 'sk-' + randomUUID());
  }

  function seedIdempotencyKey(userId: number): void {
    db.prepare(
      "INSERT INTO idempotency_keys (user_id, action, idempotency_key, payload_hash, response_status, response_body, created_at, expires_at) VALUES (?, 'create', ?, 'hash', 201, '{}', '2026-12-29T10:00:00.000Z', '2027-01-05T10:00:00.000Z')",
    ).run(userId, 'key-' + randomUUID());
  }

  function seedMassasClaim(userId: number): void {
    const launch = db
      .prepare(
        "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, created_at, updated_at) VALUES ('2026-12-29', '1047', 1, ?, '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z')",
      )
      .run(fixtures.worker.id);
    db.prepare(
      "INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, '2026-12-29T10:00:00.000Z', '2026-12-29T10:10:00.000Z', ?)",
    ).run(Number(launch.lastInsertRowid), userId, 'att-' + randomUUID());
  }

  function seedSalidaClaim(userId: number): void {
    const movement = db
      .prepare(
        "INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES ('2026-12-29', ?, '2026-12-29T10:00:00.000Z')",
      )
      .run(fixtures.worker.id);
    db.prepare(
      "INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, '2026-12-29T10:00:00.000Z', '2026-12-29T10:10:00.000Z', ?)",
    ).run(Number(movement.lastInsertRowid), userId, 'att-' + randomUUID());
  }

  function seedReadAttempt(userId: number): void {
    db.prepare(
      "INSERT INTO aero_movement_read_attempts (attempt_id, user_id, movement_date, sides, expires_at, created_at) VALUES (?, ?, '2026-12-29', '[\"E\"]', '2026-12-29T10:10:00.000Z', '2026-12-29T10:00:00.000Z')",
    ).run('att-' + randomUUID(), userId);
  }

  function seedSnapshot(userId: number): number {
    const result = db
      .prepare(
        "INSERT INTO aero_movement_snapshots (source_kind, attempt_id, user_id, movement_date, sides, saved_count, skipped_count, created_at) VALUES ('android_read_attempt', ?, ?, '2026-12-29', '[\"E\"]', 1, 0, '2026-12-29T10:00:00.000Z')",
      )
      .run('snap-' + randomUUID(), userId);
    return Number(result.lastInsertRowid);
  }

  function seedDispatchUnit(userId: number): number {
    const result = db
      .prepare(
        "INSERT INTO aero_dispatch_units (attempt_id, unit_index, kind, source, user_id, movement_date, side, product_code, quantity, status, armed_at, created_at, updated_at) VALUES (?, 0, 'massas', 'android_claim', ?, '2026-12-29', 'E', '1047', 10, 'armed', '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z')",
      )
      .run('unit-' + randomUUID(), userId);
    return Number(result.lastInsertRowid);
  }

  function seedStockCount(userId: number): number {
    seq += 1;
    const result = db
      .prepare(
        "INSERT INTO stock_counts (count_date, category, product_code, product_name, units_per_box, boxes_total, units_total, created_at, updated_at, user_id) VALUES ('2026-12-29', 'massas', ?, 'Produto', 10, 1, 10, '2026-12-29T10:00:00.000Z', '2026-12-29T10:00:00.000Z', ?)",
      )
      .run('SC' + seq + '-' + randomUUID().slice(0, 8), userId);
    return Number(result.lastInsertRowid);
  }

  // ---- (a) Cada efímera por separado: DELETE 200 y el usuario desaparece ----

  const ephemeralCases: Array<{
    name: string;
    seed: (userId: number) => unknown;
    table: string;
    expectKeptNulled?: boolean;
  }> = [
    { name: 'notificación', seed: seedNotification, table: 'user_notifications' },
    { name: 'clave de idempotencia', seed: seedIdempotencyKey, table: 'idempotency_keys' },
    { name: 'claim de massas', seed: seedMassasClaim, table: 'massa_launch_dispatches' },
    { name: 'claim de salida', seed: seedSalidaClaim, table: 'salida_movement_dispatches' },
    { name: 'read attempt', seed: seedReadAttempt, table: 'aero_movement_read_attempts' },
    { name: 'snapshot', seed: seedSnapshot, table: 'aero_movement_snapshots', expectKeptNulled: true },
    { name: 'dispatch unit', seed: seedDispatchUnit, table: 'aero_dispatch_units', expectKeptNulled: true },
    { name: 'stock count', seed: seedStockCount, table: 'stock_counts', expectKeptNulled: true },
  ];

  for (const testCase of ephemeralCases) {
    it('excluye con solo una efímera: ' + testCase.name, async () => {
      const target = createTarget();
      const seeded = testCase.seed(target);
      const res = await deleteUser(target);
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(userExists(target), false);
      if (testCase.expectKeptNulled) {
        const row = db
          .prepare('SELECT user_id FROM ' + testCase.table + ' WHERE id = ?')
          .get(seeded as number) as { user_id: number | null } | undefined;
        assert.ok(row, testCase.table + ' debe conservar la fila');
        assert.equal(row.user_id, null);
      } else {
        assert.equal(
          countWhere('SELECT COUNT(*) AS n FROM ' + testCase.table + ' WHERE user_id = ?', target),
          0,
        );
      }
    });
  }

  // ---- (b) Cada historia por separado: 400 USER_HAS_HISTORY ----

  function seedReport(userId: number): void {
    seq += 1;
    db.prepare("INSERT INTO reports (user_id, turno, report_date) VALUES (?, 'tarde', ?)").run(
      userId,
      '2026-11-' + String(10 + (seq % 18)).padStart(2, '0'),
    );
  }

  function seedMassaLaunch(userId: number): void {
    db.prepare(
      "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, created_at, updated_at) VALUES ('2026-12-28', '1047', 2, ?, '2026-12-28T10:00:00.000Z', '2026-12-28T10:00:00.000Z')",
    ).run(userId);
  }

  function seedSalidaMovement(userId: number): void {
    db.prepare(
      "INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES ('2026-12-28', ?, '2026-12-28T10:00:00.000Z')",
    ).run(userId);
  }

  const historyCases: Array<{
    name: string;
    seed: (userId: number) => void;
    counts: { reports: number; massa_launches: number; salida_movements: number; total: number };
  }> = [
    { name: 'report', seed: seedReport, counts: { reports: 1, massa_launches: 0, salida_movements: 0, total: 1 } },
    { name: 'massa_launch', seed: seedMassaLaunch, counts: { reports: 0, massa_launches: 1, salida_movements: 0, total: 1 } },
    { name: 'salida_movement', seed: seedSalidaMovement, counts: { reports: 0, massa_launches: 0, salida_movements: 1, total: 1 } },
  ];

  for (const testCase of historyCases) {
    it('bloquea con historia: ' + testCase.name, async () => {
      const target = createTarget();
      testCase.seed(target);
      const res = await deleteUser(target);
      assert.equal(res.statusCode, 400, res.body);
      const body = JSON.parse(res.body) as { code?: string; history_counts?: unknown };
      assert.equal(body.code, 'USER_HAS_HISTORY');
      assert.deepEqual(body.history_counts, testCase.counts);
      assert.equal(userExists(target), true);
    });
  }

  // ---- (c) Mixto: bloquea solo por la historia, sin tocar las efímeras ----

  it('mixto historia + efímeras bloquea solo por la historia', async () => {
    const target = createTarget();
    seedReport(target);
    seedNotification(target);
    const snapshotId = seedSnapshot(target);
    const res = await deleteUser(target);
    assert.equal(res.statusCode, 400, res.body);
    const body = JSON.parse(res.body) as { code?: string; history_counts?: unknown };
    assert.equal(body.code, 'USER_HAS_HISTORY');
    assert.deepEqual(body.history_counts, { reports: 1, massa_launches: 0, salida_movements: 0, total: 1 });
    assert.equal(userExists(target), true);
    assert.equal(countWhere('SELECT COUNT(*) AS n FROM user_notifications WHERE user_id = ?', target), 1);
    const snapshot = db.prepare('SELECT user_id FROM aero_movement_snapshots WHERE id = ?').get(snapshotId) as { user_id: number };
    assert.equal(snapshot.user_id, target);
  });

  // ---- (d) listUsers expone el indicador ----

  it('listUsers expone has_history e history_counts correctos', async () => {
    const withHistory = createTarget();
    seedReport(withHistory);
    seedMassaLaunch(withHistory);
    const withoutHistory = createTarget();
    seedNotification(withoutHistory);

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: { authorization: 'Bearer ' + adminToken },
    });
    assert.equal(res.statusCode, 200, res.body);
    const users = (JSON.parse(res.body) as { users: Array<Record<string, unknown>> }).users;
    const a = users.find((user) => user.id === withHistory);
    const b = users.find((user) => user.id === withoutHistory);
    assert.ok(a && b);
    assert.equal(a.has_history, true);
    assert.deepEqual(a.history_counts, { reports: 1, massa_launches: 1, salida_movements: 0, total: 2 });
    assert.equal(b.has_history, false);
    assert.deepEqual(b.history_counts, { reports: 0, massa_launches: 0, salida_movements: 0, total: 0 });
  });

  // ---- (e) Purga periódica ----

  it('purgeEphemeralUserData conserva la ventana y borra fuera de ella, con conteos', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const owner = fixtures.worker.id;
    const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

    const notif = db.prepare(
      "INSERT INTO user_notifications (user_id, type, severity, title, body, source_key, created_at, read_at) VALUES (?, 'dispatch_failed', 'alert', 't', 'b', ?, ?, ?)", 
    );
    notif.run(owner, 'purge-read-old-' + randomUUID(), iso(40), iso(31));
    notif.run(owner, 'purge-read-fresh-' + randomUUID(), iso(10), iso(5));
    notif.run(owner, 'purge-unread-old-' + randomUUID(), iso(91), null);
    notif.run(owner, 'purge-unread-fresh-' + randomUUID(), iso(89), null);

    const launch = db
      .prepare(
        "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, created_at, updated_at) VALUES ('2026-12-30', '1047', 1, ?, ?, ?)",
      )
      .run(owner, iso(0), iso(0));
    const launch2 = db
      .prepare(
        "INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, created_at, updated_at) VALUES ('2026-12-30', '1048', 1, ?, ?, ?)",
      )
      .run(owner, iso(0), iso(0));
    db.prepare(
      'INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, ?, ?, ?)',
    ).run(Number(launch.lastInsertRowid), owner, iso(1), new Date(now.getTime() - 1000).toISOString(), 'm-old');
    db.prepare(
      'INSERT INTO massa_launch_dispatches (launch_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, ?, ?, ?)',
    ).run(Number(launch2.lastInsertRowid), owner, iso(0), new Date(now.getTime() + 60000).toISOString(), 'm-fresh');

    const movement = db
      .prepare("INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES ('2026-12-30', ?, ?)")
      .run(owner, iso(0));
    const movement2 = db
      .prepare("INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES ('2026-12-30', ?, ?)")
      .run(owner, iso(0));
    db.prepare(
      'INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, ?, ?, ?)',
    ).run(Number(movement.lastInsertRowid), owner, iso(1), new Date(now.getTime() - 1000).toISOString(), 's-old');
    db.prepare(
      'INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at, attempt_id) VALUES (?, ?, ?, ?, ?)',
    ).run(Number(movement2.lastInsertRowid), owner, iso(0), new Date(now.getTime() + 60000).toISOString(), 's-fresh');

    const attempt = db.prepare(
      "INSERT INTO aero_movement_read_attempts (attempt_id, user_id, movement_date, sides, expires_at, created_at) VALUES (?, ?, '2026-12-30', '[\"E\"]', ?, ?)", 
    );
    attempt.run('purge-att-old-' + randomUUID(), owner, iso(8), iso(9));
    attempt.run('purge-att-recent-' + randomUUID(), owner, iso(6), iso(7));
    attempt.run('purge-att-live-' + randomUUID(), owner, new Date(now.getTime() + 60000).toISOString(), iso(0));

    const counts = purgeEphemeralUserData(db, now);
    assert.deepEqual(counts, {
      notifications: 2,
      massa_dispatch_claims: 1,
      salida_dispatch_claims: 1,
      aero_read_attempts: 1,
      total: 5,
    });

    const remainingKeys = (
      db.prepare("SELECT source_key FROM user_notifications WHERE source_key LIKE 'purge-%'").all() as Array<{ source_key: string }>
    ).map((row) => row.source_key.split('-').slice(0, 3).join('-'));
    assert.deepEqual(remainingKeys.sort(), ['purge-read-fresh', 'purge-unread-fresh']);
    assert.ok(db.prepare("SELECT movement_id FROM salida_movement_dispatches WHERE attempt_id = 's-fresh'").get());
    assert.equal(db.prepare("SELECT movement_id FROM salida_movement_dispatches WHERE attempt_id = 's-old'").get(), undefined);
    assert.ok(db.prepare("SELECT launch_id FROM massa_launch_dispatches WHERE attempt_id = 'm-fresh'").get());
    assert.equal(db.prepare("SELECT launch_id FROM massa_launch_dispatches WHERE attempt_id = 'm-old'").get(), undefined);
  });
});
