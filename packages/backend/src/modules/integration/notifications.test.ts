import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import type DatabaseType from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { migrateDatabase } from '../../db/migrations.js';
import { SCHEMA_VERSION } from '../../db/schema-version.js';
import { PLANT_WS_URL } from './aero.bridge-security.js';
import { saveAeroVaultSettings } from './aero.settings.service.js';
import {
  applyDispatchUnitOutcomes,
  applySalidaItemOutcomes,
  recordDispatchUnits,
  resolveDispatchUnitsFromSnapshot,
} from './aero.dispatch-units.service.js';
import type { NotificationItem } from '../notifications/notifications.schema.js';
import { listNotifications } from '../notifications/notifications.service.js';

/**
 * Buzón de avisos (MVP Vía 1): los avisos se derivan del estado durable de
 * `aero_dispatch_units` con un barrido idempotente por intento, y el buzón
 * es estrictamente del dueño — otro usuario ni lo ve ni lo marca.
 */
describe('notificaciones por usuario (MVP)', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: DatabaseType.Database;
  let fixtures: TestFixtures;
  const today = getSaoPauloDateString();
  const vaultKey = Buffer.from(TEST_VAULT_KEY, 'base64');
  let workerHeaders: Record<string, string>;
  let adminHeaders: Record<string, string>;

  function tokenFor(id: number, username: string, role: string): Record<string, string> {
    const token = jwt.sign(
      { sub: id, username, role, security_version: 1 },
      fixtures.jwtSecret,
    );
    return { authorization: `Bearer ${token}` };
  }

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    // Credencial configurada para admin y worker: el aviso I2 no debe
    // aparecer en estas pruebas (tiene su propia prueba con un tercer usuario).
    for (const identity of [fixtures.admin, fixtures.worker]) {
      saveAeroVaultSettings(
        db,
        identity.id,
        { wsUrl: PLANT_WS_URL, username: identity.username.toUpperCase(), password: 'erp-password' },
        vaultKey,
      );
    }
    workerHeaders = tokenFor(fixtures.worker.id, fixtures.worker.username, 'Trabalhador');
    adminHeaders = tokenFor(fixtures.admin.id, fixtures.admin.username, 'Administrador');
  });
  after(async () => {
    await app.close();
    db.close();
  });

  async function list(headers: Record<string, string>, query = ''): Promise<{ items: NotificationItem[]; unreadCount: number }> {
    const response = await app.inject({ method: 'GET', url: `/api/notifications${query}`, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as { items: NotificationItem[]; unreadCount: number };
  }

  function makeSnapshot(attemptId: string): number {
    const row = db
      .prepare(
        `INSERT INTO aero_movement_snapshots
           (source_kind, attempt_id, user_id, ticket_id, movement_date, sides, saved_count, skipped_count, raw_hash, created_at)
         VALUES ('android_read_attempt', ?, ?, NULL, ?, '["E"]', 0, 0, NULL, ?)`,
      )
      .run(attemptId, fixtures.worker.id, today, new Date().toISOString());
    return Number(row.lastInsertRowid);
  }

  function recordAttempt(
    attemptId: string,
    status: 'armed' | 'uncertain',
    units: Array<{ productCode: string; quantity: number; launchIds?: number[] }>,
    userId: number = fixtures.worker.id,
  ): void {
    recordDispatchUnits(db, {
      attemptId,
      kind: 'massas',
      source: 'android_claim',
      userId,
      movementDate: today,
      side: 'E',
      status,
      units: units.map((unit) => ({
        launchIds: unit.launchIds ?? [],
        movementId: null,
        itemIds: [],
        productCode: unit.productCode,
        quantity: unit.quantity,
        operatorNames: [fixtures.worker.username],
      })),
    });
  }

  it('exige JWT', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/notifications' });
    assert.equal(response.statusCode, 401);
  });

  it('armed → uncertain genera dispatch_uncertain (C2) una sola vez, agrupado por intento', async () => {
    recordAttempt('att-uncertain', 'uncertain', [
      { productCode: '1047', quantity: 162, launchIds: [546] },
    ]);
    const first = await list(workerHeaders);
    const matches = first.items.filter((item) => item.type === 'dispatch_uncertain');
    assert.equal(matches.length, 1);
    const item = matches[0]!;
    assert.equal(item.severity, 'alert');
    assert.match(item.title, /NÃO envie de novo/);
    assert.match(item.body, /Não lance de novo/);
    assert.equal(item.payload.attemptId, 'att-uncertain');
    assert.equal(item.payload.productName, 'MASSA ROLO 2KG');
    assert.equal(item.payload.quantity, 162);
    assert.equal(item.payload.unitCount, 1);
    assert.equal(item.payload.launchId, 546);
    assert.equal(item.readAt, null);

    // El barrido se repite en cada listado: la source_key impide el duplicado.
    const second = await list(workerHeaders);
    assert.equal(second.items.filter((entry) => entry.type === 'dispatch_uncertain').length, 1);
  });

  it('uncertain → failed genera dispatch_failed (C1)', async () => {
    recordAttempt('att-failed', 'uncertain', [{ productCode: '1045', quantity: 40 }]);
    applyDispatchUnitOutcomes(db, 'att-failed', ['failed']);
    const { items } = await list(workerHeaders);
    const failed = items.find(
      (item) => item.type === 'dispatch_failed' && item.payload.attemptId === 'att-failed',
    );
    assert.ok(failed, 'falta el aviso de fallo');
    assert.equal(failed.severity, 'alert');
  });

  it('uncertain → reconciled con asiento genera uncertain_resolved_present (C3) con entLan', async () => {
    recordAttempt('att-resolved', 'uncertain', [{ productCode: '1192', quantity: 30 }]);
    const later = new Date(Date.now() + 60_000).toISOString();
    resolveDispatchUnitsFromSnapshot(db, {
      snapshotId: makeSnapshot('att-read-1'),
      attemptId: 'att-read-1',
      date: today,
      sides: ['E'],
      seats: [
        {
          ent_lan: 36871,
          product_code: '1192',
          quantity: 30,
          entry_date: today,
          operator_name: fixtures.worker.username,
          movement_type: 'E',
        },
      ],
      skipped: 0,
      sourceStartedAt: later,
    });
    const { items } = await list(workerHeaders);
    const resolved = items.find(
      (item) => item.type === 'uncertain_resolved_present' && item.payload.attemptId === 'att-resolved',
    );
    assert.ok(resolved, 'falta el aviso de incierto resuelto presente');
    assert.equal(resolved.severity, 'alert');
    assert.equal(resolved.payload.entLan, 36871);
  });

  it('uncertain → verified_absent genera uncertain_resolved_absent (C4)', async () => {
    recordAttempt('att-absent', 'uncertain', [{ productCode: '5000', quantity: 25 }]);
    const later = new Date(Date.now() + 60_000).toISOString();
    resolveDispatchUnitsFromSnapshot(db, {
      snapshotId: makeSnapshot('att-read-2'),
      attemptId: 'att-read-2',
      date: today,
      sides: ['E'],
      seats: [],
      skipped: 0,
      sourceStartedAt: later,
    });
    const { items } = await list(workerHeaders);
    const resolved = items.find(
      (item) => item.type === 'uncertain_resolved_absent' && item.payload.attemptId === 'att-absent',
    );
    assert.ok(resolved, 'falta el aviso de incierto resuelto ausente');
    assert.match(resolved.body, /Agora sim você pode lançar de novo/);
  });

  it('confirmación directa sin incierto es dispatch_confirmed y solo de buzón (I1)', async () => {
    recordAttempt('att-confirmed', 'armed', [{ productCode: '1045', quantity: 10 }]);
    applyDispatchUnitOutcomes(db, 'att-confirmed', ['confirmed']);
    const { items } = await list(workerHeaders);
    const confirmed = items.find(
      (item) => item.type === 'dispatch_confirmed' && item.payload.attemptId === 'att-confirmed',
    );
    assert.ok(confirmed, 'falta el aviso de confirmación');
    assert.equal(confirmed.severity, 'center');
  });

  it('parte confirmada y parte fallida en un intento es dispatch_partial (C6), un solo aviso', async () => {
    recordAttempt('att-partial', 'uncertain', [
      { productCode: '1045', quantity: 40 },
      { productCode: '1192', quantity: 30 },
    ]);
    applyDispatchUnitOutcomes(db, 'att-partial', ['confirmed', 'failed']);
    const { items } = await list(workerHeaders);
    const partials = items.filter(
      (item) => item.type === 'dispatch_partial' && item.payload.attemptId === 'att-partial',
    );
    assert.equal(partials.length, 1);
    assert.equal(partials[0]!.severity, 'alert');
    assert.equal(partials[0]!.payload.unitCount, 2);
  });

  it('el veredicto parcial de Salida sin listas por item también genera dispatch_partial', async () => {
    const now = new Date().toISOString();
    const movement = db
      .prepare('INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES (?, ?, ?)')
      .run(today, fixtures.worker.id, now);
    const movementId = Number(movement.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
       VALUES (?, ?, ?, 'embalagens', ?, ?)`,
    );
    const itemA = Number(insertItem.run(movementId, '9001', 'SACO 10KG', 5, 0).lastInsertRowid);
    const itemB = Number(insertItem.run(movementId, '9002', 'SACO 20KG', 3, 1).lastInsertRowid);
    db.prepare(
      `INSERT INTO salida_movement_dispatches (movement_id, user_id, claimed_at, expires_at, attempt_id, item_ids)
       VALUES (?, ?, ?, ?, 'att-salida-partial', ?)`,
    ).run(movementId, fixtures.worker.id, now, '2999-01-01T00:00:00.000Z', JSON.stringify([itemA, itemB]));
    recordDispatchUnits(db, {
      attemptId: 'att-salida-partial',
      kind: 'salida',
      source: 'android_claim',
      userId: fixtures.worker.id,
      movementDate: today,
      side: 'S',
      status: 'uncertain',
      units: [itemA, itemB].map((itemId) => ({
        launchIds: [],
        movementId,
        itemIds: [itemId],
        productCode: '9001',
        quantity: 1,
        operatorNames: [fixtures.worker.username],
      })),
    });
    applySalidaItemOutcomes(db, { movementId, status: 'partial', claimedItemIds: [itemA, itemB] });
    const { items } = await list(workerHeaders);
    const partials = items.filter(
      (item) => item.type === 'dispatch_partial' && item.payload.movementId === movementId,
    );
    assert.equal(partials.length, 1);
    assert.equal(partials[0]!.payload.attemptId, 'att-salida-partial');
  });

  it('un exceso de asientos del espejo genera possible_duplicate (C5) al autor y a los administradores', async () => {
    recordAttempt('att-dup', 'uncertain', [{ productCode: '1616', quantity: 20 }]);
    const later = new Date(Date.now() + 60_000).toISOString();
    resolveDispatchUnitsFromSnapshot(db, {
      snapshotId: makeSnapshot('att-read-3'),
      attemptId: 'att-read-3',
      date: today,
      sides: ['E'],
      seats: [
        {
          ent_lan: 5001,
          product_code: '1616',
          quantity: 20,
          entry_date: today,
          operator_name: fixtures.worker.username,
          movement_type: 'E',
        },
      ],
      skipped: 0,
      sourceStartedAt: later,
    });
    // El espejo guarda los dos asientos: el que concilió (5001) y el exceso (5002).
    const insertSeat = db.prepare(
      `INSERT INTO aero_movements (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
       VALUES (?, ?, '1616', 'MASSA TOKO', 20, ?, ?, 'E', ?)`,
    );
    insertSeat.run(today, 5001, today, fixtures.worker.username, later);
    insertSeat.run(today, 5002, today, fixtures.worker.username, later);

    const workerList = await list(workerHeaders);
    const dup = workerList.items.find((item) => item.type === 'possible_duplicate');
    assert.ok(dup, 'falta el aviso de posible duplicado para el autor');
    assert.equal(dup.severity, 'alert');
    assert.equal(dup.payload.entLan, 5002);

    const adminList = await list(adminHeaders);
    assert.ok(
      adminList.items.some((item) => item.type === 'possible_duplicate' && item.payload.entLan === 5002),
      'falta el aviso de posible duplicado para el administrador',
    );

    const again = await list(workerHeaders);
    assert.equal(again.items.filter((item) => item.type === 'possible_duplicate').length, 1);
  });

  it('el buzón no cruza usuarios: ni se ve ni se marca lo ajeno', async () => {
    const workerList = await list(workerHeaders);
    assert.ok(workerList.items.length > 0);
    const foreign = workerList.items[0]!;
    const adminList = await list(adminHeaders);
    assert.ok(
      !adminList.items.some(
        (item) => item.id === foreign.id && item.type !== 'possible_duplicate',
      ),
      'el administrador no debe ver avisos de despacho del trabajador',
    );
    const mark = await app.inject({
      method: 'POST',
      url: `/api/notifications/${foreign.id}/read`,
      headers: adminHeaders,
    });
    assert.equal(mark.statusCode, 404);
    const after = await list(workerHeaders);
    assert.equal(after.items.find((item) => item.id === foreign.id)?.readAt, null);
  });

  it('cursores afterId (ascendente) y beforeId+limit (descendente)', async () => {
    const all = await list(workerHeaders, '?limit=100');
    assert.ok(all.items.length >= 3);
    const descIds = all.items.map((item) => item.id);
    assert.deepEqual(descIds, [...descIds].sort((a, b) => b - a));

    const first = descIds[descIds.length - 1]!;
    const polled = await list(workerHeaders, `?afterId=${first}`);
    const polledIds = polled.items.map((item) => item.id);
    assert.ok(polledIds.every((id) => id > first));
    assert.deepEqual(polledIds, [...polledIds].sort((a, b) => a - b));

    const page = await list(workerHeaders, `?beforeId=${descIds[0]}&limit=2`);
    assert.ok(page.items.length <= 2);
    assert.ok(page.items.every((item) => item.id < descIds[0]!));
  });

  it('read marca solo el propio y read-all deja el contador a cero', async () => {
    const before = await list(workerHeaders);
    const target = before.items.find((item) => item.readAt === null);
    assert.ok(target, 'se esperaba al menos un aviso sin leer');
    const marked = await app.inject({
      method: 'POST',
      url: `/api/notifications/${target.id}/read`,
      headers: workerHeaders,
    });
    assert.equal(marked.statusCode, 200, marked.body);
    const body = marked.json() as { item: NotificationItem; unreadCount: number };
    assert.notEqual(body.item.readAt, null);
    assert.equal(body.unreadCount, before.unreadCount - 1);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/notifications/999999/read',
      headers: workerHeaders,
    });
    assert.equal(missing.statusCode, 404);

    const all = await app.inject({
      method: 'POST',
      url: '/api/notifications/read-all',
      headers: workerHeaders,
    });
    assert.equal(all.statusCode, 200);
    assert.equal((all.json() as { unreadCount: number }).unreadCount, 0);
    const after = await list(workerHeaders);
    assert.equal(after.unreadCount, 0);
  });

  it('erp_credential_missing es silencioso y máximo uno por día de planta (I2)', async () => {
    const roleRow = db
      .prepare("SELECT id FROM roles WHERE name = 'Trabalhador'")
      .get() as { id: number };
    const inserted = db
      .prepare(
        'INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)',
      )
      .run('sem-credencial', 'hash', 'Sem Credencial', roleRow.id);
    const userId = Number(inserted.lastInsertRowid);
    const headers = tokenFor(userId, 'sem-credencial', 'Trabalhador');
    const first = await list(headers);
    const missing = first.items.filter((item) => item.type === 'erp_credential_missing');
    assert.equal(missing.length, 1);
    assert.equal(missing[0]!.severity, 'silent');
    const second = await list(headers);
    assert.equal(second.items.filter((item) => item.type === 'erp_credential_missing').length, 1);
  });

  it('password_change_pending aparece mientras must_change_password siga activo (I3)', async () => {
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(fixtures.worker.id);
    try {
      // Mientras el flag está activo, la API responde 403 en todo lo que no
      // sea el cambio de contraseña; la generación es del barrido (servicio)
      // y el aviso queda guardado en el buzón del usuario.
      const blocked = await app.inject({ method: 'GET', url: '/api/notifications', headers: workerHeaders });
      assert.equal(blocked.statusCode, 403);
      const generated = listNotifications(db, fixtures.worker.id, {});
      const pending = generated.items.filter((item) => item.type === 'password_change_pending');
      assert.equal(pending.length, 1);
      assert.equal(pending[0]!.severity, 'center');
      const again = listNotifications(db, fixtures.worker.id, {});
      assert.equal(again.items.filter((item) => item.type === 'password_change_pending').length, 1);
    } finally {
      db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(fixtures.worker.id);
    }
  });

  it('daily_summary solo se genera con actividad del día de planta anterior (S3)', async () => {
    const noonUtc = new Date(`${today}T12:00:00.000Z`);
    noonUtc.setUTCDate(noonUtc.getUTCDate() - 1);
    const yesterday = noonUtc.toISOString().slice(0, 10);
    const insertUnit = db.prepare(
      `INSERT INTO aero_dispatch_units
         (attempt_id, unit_index, kind, source, user_id, movement_date, side, launch_ids,
          movement_id, item_ids, product_code, quantity, operator_names, status, armed_at,
          uncertain_since, created_at, updated_at)
       VALUES (?, 0, 'massas', 'android_claim', ?, ?, 'E', '[]', NULL, '[]', '1045', 10, ?, ?, ?, NULL, ?, ?)`,
    );
    const nowIso = new Date().toISOString();
    const names = JSON.stringify([fixtures.worker.username]);
    insertUnit.run('att-y-confirmed', fixtures.worker.id, yesterday, names, 'confirmed', nowIso, nowIso, nowIso);
    insertUnit.run('att-y-failed', fixtures.worker.id, yesterday, names, 'failed', nowIso, nowIso, nowIso);

    const { items } = await list(workerHeaders);
    const summaries = items.filter((item) => item.type === 'daily_summary');
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]!.severity, 'center');
    assert.equal(summaries[0]!.payload.movementDate, yesterday);
    assert.deepEqual(summaries[0]!.payload.counts, {
      launched: 2,
      confirmed: 1,
      pending: 0,
      errors: 1,
    });

    // El administrador no tuvo actividad ayer: no se le genera resumen.
    const adminList = await list(adminHeaders);
    assert.equal(adminList.items.filter((item) => item.type === 'daily_summary').length, 0);
  });
});

describe('migración revisión 24 (user_notifications)', () => {
  it('migra una base en revisión 23 creando la tabla sin tocar el resto', () => {
    const db = new Database(':memory:') as DatabaseType.Database;
    const schema = readFileSync(join(import.meta.dirname, '../../db/schema.sql'), 'utf-8');
    db.exec(schema);
    db.exec('DROP INDEX IF EXISTS idx_user_notifications_user_read');
    db.exec('DROP INDEX IF EXISTS idx_user_notifications_user_id_id');
    db.exec('DROP TABLE IF EXISTS user_notifications');
    db.pragma('user_version = 23');

    const result = migrateDatabase(db);
    assert.equal(result.outcome, 'migrated');
    assert.equal(SCHEMA_VERSION, 26);
    assert.equal(db.pragma('user_version', { simple: true }), 26);
    const columns = (db.prepare('PRAGMA table_info(user_notifications)').all() as { name: string }[]).map(
      (column) => column.name,
    );
    assert.deepEqual(columns, [
      'id',
      'user_id',
      'type',
      'severity',
      'title',
      'body',
      'payload_json',
      'source_key',
      'created_at',
      'read_at',
    ]);
    const indexes = (db.prepare('PRAGMA index_list(user_notifications)').all() as { name: string }[]).map(
      (index) => index.name,
    );
    assert.ok(indexes.includes('idx_user_notifications_user_id_id'));
    assert.ok(indexes.includes('idx_user_notifications_user_read'));
    assert.equal(migrateDatabase(db).outcome, 'already-current');
    db.close();
  });
});
