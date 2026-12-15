import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { REFERENCE_DATASET } from '../../db/reference-data.js';
import { getSaoPauloDateString } from '../../utils/date.js';

function dateIn(days: number): string {
  const anchor = new Date(`${getSaoPauloDateString()}T12:00:00Z`);
  anchor.setUTCDate(anchor.getUTCDate() + days);
  return anchor.toISOString().slice(0, 10);
}

describe('Aero movements routes with provenance', () => {
  let app: import('fastify').FastifyInstance;
  let db: import('better-sqlite3').Database;
  let fixtures: TestFixtures;
  let wilkinId: number;
  let workerToken: string;
  const TODAY = dateIn(0);
  const PAST = dateIn(-1);

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
    const adminRoleId = REFERENCE_DATASET.roles.find((r) => r.name === 'Administrador')!.id;
    const inserted = db.prepare(
      'INSERT INTO users (username, password_hash, display_name, role_id, is_active, security_version) VALUES (?, ?, ?, ?, 1, 1)',
    ).run('wilkin', await bcrypt.hash('wilkin-pass', 4), 'Wilkin Admin', adminRoleId);
    wilkinId = Number(inserted.lastInsertRowid);
    workerToken = jwt.sign(
      { sub: fixtures.worker.id, username: fixtures.worker.username, role: 'Trabalhador', security_version: 1 },
      fixtures.jwtSecret,
    );
  });
  after(async () => {
    await app.close();
    db.close();
  });
  beforeEach(() => {
    db.prepare('DELETE FROM aero_movements').run();
    db.prepare('DELETE FROM aero_movement_read_attempts').run();
    db.prepare('DELETE FROM aero_movement_snapshots').run();
  });

  const auth = () => ({ authorization: `Bearer ${workerToken}` });
  async function readAttempt(date = TODAY, sides: string[] = ['E']) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/movements/read-attempts',
      headers: auth(),
      payload: { date, sides },
    });
    assert.equal(res.statusCode, 201, res.body);
    return JSON.parse(res.body) as { attemptId: string; payloadBodies: string[]; endpoint: string };
  }
  function rawSeat(overrides: Record<string, unknown> = {}) {
    return {
      ENT_LAN: 10542, PRO_COD: '001192', PRO_DES: 'MASSA QUADRADA', PRO_QTD: 90,
      ENT_DTA: TODAY, ENT_USU: 'WILKIN', ENTSAI: 'E', ...overrides,
    };
  }

  it('answers 401 without a token and requires YYYY-MM-DD', async () => {
    assert.equal((await app.inject({ method: 'GET', url: `/api/integration/aero/movements?date=${TODAY}` })).statusCode, 401);
    const missing = await app.inject({ method: 'GET', url: '/api/integration/aero/movements', headers: auth() });
    assert.equal(missing.statusCode, 400);
    assert.equal(JSON.parse(missing.body).code, 'INVALID_DATE_FORMAT');
  });

  it('rejects legacy transformed snapshot with provenance code and writes nothing', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements', headers: auth(),
      payload: { date: TODAY, movements: [{
        ent_lan: 10542, product_code: '001192', product_desc: 'MASSA QUADRADA', quantity: 90,
        entry_date: TODAY, operator_name: 'WILKIN', movement_type: 'E',
      }] },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).code, 'AERO_MOVEMENTS_PROVENANCE_REQUIRED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM aero_movements').pluck().get(), 0);
  });

  it('read-attempt returns server payloads and raw ingest stores provenance + owner', async () => {
    const attempt = await readAttempt();
    assert.equal(attempt.endpoint, 'movimentoitem?_method=PATCH');
    assert.deepEqual(JSON.parse(attempt.payloadBodies[0]), {
      _method: 'PATCH', CODFOR: null, NOMUSU: null, CODPRO: null, DTINI: TODAY, DTFIM: TODAY, ENTSAI: 'E',
    });
    const stored = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-read-attempt', headers: auth(),
      payload: { attemptId: attempt.attemptId, rawResult: { success: true, data: [rawSeat()] } },
    });
    assert.equal(stored.statusCode, 201, stored.body);
    const body = JSON.parse(stored.body);
    assert.equal(body.saved, 1);
    assert.equal(body.massas, 1);
    assert.equal(body.sourceKind, 'android_read_attempt');
    assert.equal(body.attemptId, attempt.attemptId);
    const list = await app.inject({ method: 'GET', url: `/api/integration/aero/movements?date=${TODAY}`, headers: auth() });
    const movement = JSON.parse(list.body).movements[0];
    assert.equal(movement.owner_user_id, wilkinId);
    assert.equal(movement.owner_status, 'active');
    assert.equal(movement.last_snapshot_id, body.snapshotId);
    assert.equal(movement.first_snapshot_id, body.snapshotId);
    assert.equal(movement.source_attempt_id, attempt.attemptId);
  });

  it('second read updates seat, keeps first snapshot and moves last snapshot', async () => {
    const first = await readAttempt();
    const firstStored = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-read-attempt', headers: auth(),
      payload: { attemptId: first.attemptId, rawResult: { success: true, data: [rawSeat()] } },
    });
    const second = await readAttempt();
    const secondStored = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-read-attempt', headers: auth(),
      payload: { attemptId: second.attemptId, rawResult: { success: true, data: [rawSeat({ PRO_QTD: 100 })] } },
    });
    const list = await app.inject({ method: 'GET', url: `/api/integration/aero/movements?date=${TODAY}`, headers: auth() });
    const movements = JSON.parse(list.body).movements;
    assert.equal(movements.length, 1);
    assert.equal(movements[0].quantity, 100);
    assert.equal(movements[0].first_snapshot_id, JSON.parse(firstStored.body).snapshotId);
    assert.equal(movements[0].last_snapshot_id, JSON.parse(secondStored.body).snapshotId);
  });

  it('malformed raw result and past date write nothing', async () => {
    const attempt = await readAttempt();
    const malformed = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-read-attempt', headers: auth(),
      payload: { attemptId: attempt.attemptId, rawResult: { success: false, data: [] } },
    });
    assert.equal(malformed.statusCode, 400);
    assert.equal(JSON.parse(malformed.body).code, 'AERO_MOVEMENTS_RAW_INVALID');
    const pastAttempt = await readAttempt(PAST);
    const past = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-read-attempt', headers: auth(),
      payload: { attemptId: pastAttempt.attemptId, rawResult: { success: true, data: [rawSeat({ ENT_DTA: PAST })] } },
    });
    assert.equal(past.statusCode, 409);
    assert.equal(JSON.parse(past.body).code, 'MASSAS_HISTORY_FROZEN');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM aero_movements').pluck().get(), 0);
  });

  it('from-ticket unknown attempt is 404', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/integration/aero/movements/from-ticket', headers: auth(),
      payload: { attemptId: 'missing-attempt' },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(JSON.parse(res.body).code, 'AERO_MOVEMENTS_ATTEMPT_NOT_FOUND');
  });
});
