import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { buildTestApp, TEST_VAULT_KEY, type TestFixtures } from '../../test-helper.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import {
  PLANT_WS_URL,
  PRODUCTION_PUBLIC_ORIGIN,
  normalizePinnedWsUrl,
  resolvePinnedBridgeCallbackUrl,
  resolvePinnedPublicOrigin,
} from './aero.bridge-security.js';
import { buildMassasPayloadPlan, buildSalidaPayloadPlan } from './aero.payloads.service.js';
import { applyAeroTrustMigration } from '../../db/aero-trust-migration.js';
import { classifySchema, requiredTablesFor } from '../../db/schema-version.js';
import { saveAeroVaultSettings } from './aero.settings.service.js';
import {
  issueBridgeTicket,
  newAeroAttemptId,
  redeemBridgeTicket,
  resolveBridgeCallbackUrl,
  storeBridgeTicketResult,
} from './aero.tickets.service.js';
import { aeroVaultSettingsRow } from './aero.settings.service.js';
import { findAeroSnapshotByAttempt, ingestBridgeTicketMovements } from './aero.movements.service.js';
import { bridgeTicketByAttempt } from './aero.tickets.service.js';

describe('Fase 2 pins', () => {
  it('production origin/ws are exact; dev override is explicit only', () => {
    assert.equal(resolvePinnedPublicOrigin({ NODE_ENV: 'production' }), PRODUCTION_PUBLIC_ORIGIN);
    assert.equal(resolvePinnedPublicOrigin({ NODE_ENV: 'production', PUBLIC_APP_URL: 'https://evil.example' }), null);
    assert.equal(resolvePinnedPublicOrigin({ NODE_ENV: 'development', PUBLIC_APP_URL: 'https://trindade.test/' }), 'https://trindade.test');
    assert.equal(normalizePinnedWsUrl(`${PLANT_WS_URL}///`, { NODE_ENV: 'production' }), PLANT_WS_URL);
    assert.equal(normalizePinnedWsUrl('http://192.168.25.250:1453', { NODE_ENV: 'production' }), null);
    assert.equal(normalizePinnedWsUrl('http://10.0.0.1/api', { NODE_ENV: 'production', AERO_DEV_WS_URL: 'http://10.0.0.1/api' }), null);
    assert.equal(normalizePinnedWsUrl('http://10.0.0.1/api/', { NODE_ENV: 'development', AERO_DEV_WS_URL: 'http://10.0.0.1/api' }), 'http://10.0.0.1/api');
  });

  it('callback allowlist rejects foreign/unknown query and puts aero_attempt before aero_data', () => {
    const ok = resolvePinnedBridgeCallbackUrl('movimentos', '/salida-history?date=2026-12-15', PRODUCTION_PUBLIC_ORIGIN, 'attempt-1');
    assert.equal(ok, `${PRODUCTION_PUBLIC_ORIGIN}/salida-history?date=2026-12-15&aero_attempt=attempt-1&aero_action=movimentos&aero_data=`);
    assert.equal(resolvePinnedBridgeCallbackUrl('test', 'https://evil.example/massas-launch', PRODUCTION_PUBLIC_ORIGIN, 'a'), null);
    assert.equal(resolvePinnedBridgeCallbackUrl('test', '/unknown', PRODUCTION_PUBLIC_ORIGIN, 'a'), null);
    assert.equal(resolvePinnedBridgeCallbackUrl('test', '/massas-launch?next=https://evil.example', PRODUCTION_PUBLIC_ORIGIN, 'a'), null);
    assert.equal(resolvePinnedBridgeCallbackUrl('test', '/massas-launch?aero_attempt=other', PRODUCTION_PUBLIC_ORIGIN, 'a'), null);
  });
});

describe('Fase 2 migration 19->20', () => {
  it('legacy mirror stays NULL provenance, columns/tables appear, version stamps 20', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE aero_integration_settings (id INTEGER PRIMARY KEY, user_id INTEGER);
      CREATE TABLE aero_bridge_tickets (id INTEGER PRIMARY KEY, user_id INTEGER);
      CREATE TABLE massa_launch_dispatches (launch_id INTEGER PRIMARY KEY, user_id INTEGER);
      CREATE TABLE salida_movement_dispatches (movement_id INTEGER PRIMARY KEY, user_id INTEGER);
      CREATE TABLE aero_movements (
        id INTEGER PRIMARY KEY, movement_date TEXT, ent_lan INTEGER, product_code TEXT,
        product_desc TEXT, quantity REAL, entry_date TEXT, operator_name TEXT, movement_type TEXT, synced_at TEXT
      );
      INSERT INTO users VALUES (1);
      INSERT INTO aero_movements VALUES (1,'2026-12-15',36813,'000039','',528,'2026-12-15','JOSIANE','E','2026-12-15T00:00:00Z');
      PRAGMA user_version = 19;
    `);
    applyAeroTrustMigration(db);
    applyAeroTrustMigration(db); // idempotent
    assert.equal(db.pragma('user_version', { simple: true }), 20);
    const seat = db.prepare('SELECT first_snapshot_id, last_snapshot_id FROM aero_movements').get() as {
      first_snapshot_id: number | null; last_snapshot_id: number | null;
    };
    assert.deepEqual(seat, { first_snapshot_id: null, last_snapshot_id: null });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[];
    assert.ok(tables.includes('aero_movement_snapshots'));
    assert.ok(tables.includes('aero_movement_read_attempts'));
    db.close();
  });

  it('DB19/DB20/DB21/DB22/DB23/DB24/DB25/DB26/DB27 classify outdated, DB28 current inventory', () => {
    const report19 = classifySchema({ version: 19, integrity: 'ok', tables: [...requiredTablesFor(19)] });
    assert.equal(report19.verdict, 'outdated');
    assert.deepEqual(report19.missingTables, []);
    const report20 = classifySchema({ version: 20, integrity: 'ok', tables: [...requiredTablesFor(20)] });
    assert.equal(report20.verdict, 'outdated');
    assert.deepEqual(report20.missingTables, []);
    const report21 = classifySchema({ version: 21, integrity: 'ok', tables: [...requiredTablesFor(21)] });
    assert.equal(report21.verdict, 'outdated');
    assert.deepEqual(report21.missingTables, []);
    const report22 = classifySchema({ version: 22, integrity: 'ok', tables: [...requiredTablesFor(22)] });
    assert.equal(report22.verdict, 'outdated');
    const report23 = classifySchema({ version: 23, integrity: 'ok', tables: [...requiredTablesFor(23)] });
    assert.equal(report23.verdict, 'outdated');
    assert.deepEqual(report23.missingTables, []);
    const report24 = classifySchema({ version: 24, integrity: 'ok', tables: [...requiredTablesFor(24)] });
    assert.equal(report24.verdict, 'outdated');
    assert.deepEqual(report24.missingTables, []);
    const report25 = classifySchema({ version: 25, integrity: 'ok', tables: [...requiredTablesFor(25)] });
    assert.equal(report25.verdict, 'outdated');
    assert.deepEqual(report25.missingTables, []);
    const report26 = classifySchema({ version: 26, integrity: 'ok', tables: [...requiredTablesFor(26)] });
    assert.equal(report26.verdict, 'outdated');
    assert.deepEqual(report26.missingTables, []);
    const report27 = classifySchema({ version: 27, integrity: 'ok', tables: [...requiredTablesFor(27)] });
    assert.equal(report27.verdict, 'outdated');
    assert.deepEqual(report27.missingTables, []);
    const report28 = classifySchema({ version: 28, integrity: 'ok', tables: [...requiredTablesFor(28)] });
    assert.equal(report28.verdict, 'outdated');
    assert.deepEqual(report28.missingTables, []);
    const report29 = classifySchema({ version: 29, integrity: 'ok', tables: [...requiredTablesFor(29)] });
    assert.equal(report29.verdict, 'outdated');
    assert.deepEqual(report29.missingTables, []);
    const report30 = classifySchema({ version: 30, integrity: 'ok', tables: [...requiredTablesFor(30)] });
    assert.equal(report30.verdict, 'current');
    assert.deepEqual(report30.missingTables, []);
  });
});

describe('Fase 2 payloads/import/from-ticket', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>['app'];
  let db: Database.Database;
  let fixtures: TestFixtures;
  const today = getSaoPauloDateString();
  const vaultKey = Buffer.from(TEST_VAULT_KEY, 'base64');

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    saveAeroVaultSettings(db, fixtures.admin.id, {
      wsUrl: PLANT_WS_URL, username: 'ADMIN', password: 'erp-password',
    }, vaultKey);
  });
  after(async () => {
    await app.close();
    db.close();
  });

  function launch(code: string, boxes: number, userId = fixtures.admin.id, date = today) {
    const now = new Date().toISOString();
    const row = db.prepare(
      `INSERT INTO massa_launches (launch_date, product_code, boxes, user_id, ent_lan, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    ).run(date, code, boxes, userId, now, now);
    return Number(row.lastInsertRowid);
  }

  it('launchGroups aggregate same product/date/owner and reject mixed/foreign/unknown', () => {
    const a = launch('1045', 2);
    const b = launch('1045', 3);
    const plan = buildMassasPayloadPlan(db, [[a, b]], { userId: fixtures.admin.id, isAdmin: true });
    assert.equal(plan.payloads.length, 1);
    assert.equal(plan.payloads[0].PRO_QTD, 5000); // 5 boxes * 10 units * 100
    assert.equal(plan.payloads[0].ENT_OBS, `Trindade #${a}, #${b}`);
    const otherProduct = launch('60', 1);
    assert.throws(() => buildMassasPayloadPlan(db, [[a, otherProduct]], { userId: fixtures.admin.id, isAdmin: true }));
    assert.throws(() => buildMassasPayloadPlan(db, [[999999]], { userId: fixtures.admin.id, isAdmin: true }));
    const foreign = launch('1045', 1, fixtures.worker.id);
    assert.throws(() => buildMassasPayloadPlan(db, [[foreign]], { userId: fixtures.admin.id, isAdmin: false }));
  });

  it('salida plan requires items of that movement and orders by position', () => {
    const now = new Date().toISOString();
    const mov = db.prepare(
      'INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES (?, ?, ?)',
    ).run(today, fixtures.admin.id, now);
    const movementId = Number(mov.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
       VALUES (?, ?, ?, 'embalagens', ?, ?)`,
    );
    const second = Number(insertItem.run(movementId, '1356', 'EMBALAG. DISCO 400g', 20, 2).lastInsertRowid);
    const first = Number(insertItem.run(movementId, '1357', 'EMBALAG. DISCO 200g', 10, 1).lastInsertRowid);
    const plan = buildSalidaPayloadPlan(db, movementId, [second, first], { userId: fixtures.admin.id, isAdmin: true });
    assert.deepEqual(plan.itemIds, [first, second]);
    assert.deepEqual(plan.payloads.map((payload) => payload.PRO_COD), ['001357', '001356']);
    assert.throws(() => buildSalidaPayloadPlan(db, movementId, [999999], { userId: fixtures.admin.id, isAdmin: true }));
  });

  it('ticket movimentos result ingests snapshot; from-ticket is idempotent', () => {
    const attemptId = newAeroAttemptId();
    const issued = issueBridgeTicket(db, {
      userId: fixtures.admin.id,
      action: 'movimentos',
      payloadBodies: [JSON.stringify({ _method: 'PATCH', ENTSAI: 'E', DTINI: today, DTFIM: today })],
      callbackUrl: resolveBridgeCallbackUrl('movimentos', '/massas-history', 'http://localhost:3000', attemptId)!,
      publicAppUrl: 'http://localhost:3000',
      attemptId,
      vaultVersion: aeroVaultSettingsRow(db, fixtures.admin.id)!.vault_version,
      movementDate: today,
      movementSides: ['E'],
    });
    assert.equal(redeemBridgeTicket(db, issued.ticket, vaultKey).ok, true);
    const stored = storeBridgeTicketResult(db, issued.ticket, {
      success: true,
      data: [
        { ENT_LAN: 36813, PRO_COD: '000039', PRO_DES: '', PRO_QTD: 528, ENT_DTA: today, ENT_USU: 'JOSIANE', ENTSAI: 'E' },
        { ENT_LAN: 40001, PRO_COD: '001045', PRO_DES: 'MASSA CASEIRA', PRO_QTD: 20, ENT_DTA: today, ENT_USU: fixtures.admin.username.toUpperCase(), ENTSAI: 'E' },
      ],
    });
    assert.equal(stored.ok, true);
    assert.ok(stored.ok && stored.snapshotId);
    const snapshot = findAeroSnapshotByAttempt(db, attemptId);
    assert.equal(snapshot?.saved, 1);
    assert.equal(snapshot?.skipped, 1);
    const again = ingestBridgeTicketMovements(db, bridgeTicketByAttempt(db, attemptId)!);
    assert.equal(again && 'snapshotId' in again && again.snapshotId, snapshot?.snapshotId);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM aero_movements WHERE ent_lan = 36813').pluck().get(), 0);
  });

  it('import derives from exact proven seat and rejects invented/contradictory without rows', async () => {
    const token = jwt.sign(
      { sub: fixtures.admin.id, username: fixtures.admin.username, role: 'Administrador', security_version: 1 },
      fixtures.jwtSecret,
    );
    const headers = { authorization: `Bearer ${token}` };
    const invented = await app.inject({
      method: 'POST', url: '/api/massas-launch', headers,
      payload: { date: today, ent_lan: 987654 },
    });
    assert.equal(invented.statusCode, 409);
    assert.equal(invented.json().code, 'MASSAS_SEAT_MISMATCH');

    const contradictory = await app.inject({
      method: 'POST', url: '/api/massas-launch', headers,
      payload: { date: today, items: [{ ent_lan: 40001, product_code: '1045', boxes: 99 }] },
    });
    assert.equal(contradictory.statusCode, 409);
    assert.equal(contradictory.json().code, 'MASSAS_SEAT_MISMATCH');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM massa_launches WHERE ent_lan = 40001').pluck().get(), 0);

    const derived = await app.inject({
      method: 'POST', url: '/api/massas-launch', headers,
      payload: { date: today, ent_lan: 40001 },
    });
    assert.equal(derived.statusCode, 201, derived.body);
    assert.equal(derived.json().created[0].boxes, 2);
    assert.equal(derived.json().created[0].product_code, '1045');
  });
});
