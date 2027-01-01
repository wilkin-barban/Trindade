import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import {
  createServiceToken,
  hashServiceToken,
  resetStockIngestRateLimit,
  revokeServiceToken,
  verifyServiceToken,
} from './aero.stock-ingest.service.js';
import { STOCK_SNAPSHOT_INGEST_SCOPE } from './aero.stock-ingest.schema.js';

/**
 * La ingesta de saldos por la ruta, con su credencial de máquina.
 *
 * Lo que se afirma: el token de servicio es la única llave de este POST (un JWT de operario no
 * publica), su alcance es solo este POST (otro alcance es 403), la base guarda el hash y nunca el
 * token, revocar apaga la credencial, y lo publicado se lee después por la lectura JWT con el saldo
 * derivado en el servidor y la procedencia `in_situ_agent` — el mismo contrato que sirve la siembra
 * del prototipo.
 */
describe('Aero stock snapshot ingest', () => {
  let app: import('fastify').FastifyInstance;
  let db: import('better-sqlite3').Database;
  let fixtures: TestFixtures;
  let workerToken: string;
  let serviceToken: string;

  const BODY = {
    capturedAt: '2026-12-30T14:05:00.000Z',
    balances: [
      { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', unit: 'UN', estQua: 5591, estOut: 12, avgCost: 7.5 },
      { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', unit: 'UN', estQua: 8336, estOut: 0 },
    ],
    lots: [
      { productCode: '005000', lotCode: '10', lotType: 'P', quantity: 100, balance: 100, madeOn: '2021-10-19', expiresOn: '2021-10-19' },
    ],
    movements: [
      {
        movementDate: '2026-12-30', entLan: 37184, productCode: '001047',
        productDesc: 'MASSA PARA PASTEL ROLO 2 KG', quantity: 162, entryDate: '2026-12-30',
        operatorName: 'WILKIN', movementType: 'E',
      },
    ],
  };

  before(async () => {
    const built = await buildTestApp();
    app = built.app;
    db = built.db;
    fixtures = built.fixtures;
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
    db.prepare('DELETE FROM aero_stock_lots').run();
    db.prepare('DELETE FROM aero_stock_balances').run();
    db.prepare('DELETE FROM aero_stock_snapshots').run();
    db.prepare('DELETE FROM aero_movements').run();
    db.prepare('DELETE FROM aero_service_tokens').run();
    resetStockIngestRateLimit();
    serviceToken = createServiceToken(db, { name: 'agente-in-situ' }).token;
  });

  const machine = (token: string) => ({ authorization: `Bearer ${token}` });
  const expectStatus = (res: { statusCode: number; body: string }, expected: number) => {
    assert.equal(res.statusCode, expected, res.body);
  };
  const post = (headers?: Record<string, string>, payload: unknown = BODY) =>
    app.inject({ method: 'POST', url: '/api/integration/aero/stock-snapshots', headers, payload: payload as object });

  it('stores only the hash of the token, never the token itself', () => {
    const row = db.prepare('SELECT token_hash FROM aero_service_tokens WHERE name = ?').get('agente-in-situ') as { token_hash: string };
    assert.equal(row.token_hash, hashServiceToken(serviceToken));
    assert.notEqual(row.token_hash, serviceToken);
    assert.equal(row.token_hash.includes(serviceToken), false);
  });

  it('answers 401 without a token, with a garbage token and with a user JWT', async () => {
    assert.equal((await post()).statusCode, 401);
    assert.equal((await post(machine('trnd_svc_no-existe'))).statusCode, 401);
    assert.equal((await post(machine(workerToken))).statusCode, 401);
  });

  it('answers 403 to a token minted for another scope', async () => {
    const other = createServiceToken(db, { name: 'otro-alcance', scope: 'otra:cosa' }).token;
    const res = await post(machine(other));
    assert.equal(res.statusCode, 403, res.body);
    assert.equal((JSON.parse(res.body) as { code: string }).code, 'AERO_STOCK_INGEST_FORBIDDEN_SCOPE');
  });

  it('stops authenticating a token once it is revoked', async () => {
    assert.equal(revokeServiceToken(db, 'agente-in-situ'), true);
    assert.equal((await post(machine(serviceToken))).statusCode, 401);
    assert.equal(verifyServiceToken(db, serviceToken, STOCK_SNAPSHOT_INGEST_SCOPE).ok, false);
  });

  it('rejects a body that carries a computed saldo or misses a component', async () => {
    const withSaldo = { ...BODY, balances: [{ ...BODY.balances[0], saldo: 5579 }] };
    assert.equal((await post(machine(serviceToken), withSaldo)).statusCode, 400);
    const missing = { ...BODY, balances: [{ productCode: '005000', productName: 'X', estQua: 10 }] };
    assert.equal((await post(machine(serviceToken), missing)).statusCode, 400);
    const empty = { ...BODY, balances: [] };
    assert.equal((await post(machine(serviceToken), empty)).statusCode, 400);
  });

  it('stores the snapshot with the server-derived saldo and the in_situ_agent provenance', async () => {
    const res = await post(machine(serviceToken));
    assert.equal(res.statusCode, 201, res.body);
    const created = JSON.parse(res.body) as { snapshotId: number; balances: number; lots: number; movements: number; rawHash: string };
    assert.equal(created.balances, 2);
    assert.equal(created.lots, 1);
    assert.equal(created.movements, 1);
    assert.match(created.rawHash, /^[0-9a-f]{64}$/);

    const read = await app.inject({
      method: 'GET',
      url: '/api/integration/aero/stock-balances/005000',
      headers: machine(workerToken),
    });
    assert.equal(read.statusCode, 200, read.body);
    const body = JSON.parse(read.body) as {
      snapshot: { source: string; rawHash: string };
      balance: { saldo: number; estQua: number; estOut: number; valuedTotal: number };
    };
    assert.equal(body.snapshot.source, 'in_situ_agent');
    assert.equal(body.snapshot.rawHash, created.rawHash);
    // 5591 − 12, derivado en el servidor: el agente nunca mandó un saldo.
    assert.equal(body.balance.saldo, 5579);
    assert.equal(body.balance.valuedTotal, 41932.5);

    const movements = await app.inject({
      method: 'GET',
      url: '/api/integration/aero/stock-movements?date=2026-12-30',
      headers: machine(workerToken),
    });
    const seats = (JSON.parse(movements.body) as { movements: { entLan: number; seatKind: string }[] }).movements;
    assert.equal(seats.length, 1);
    assert.equal(seats[0].entLan, 37184);
    assert.equal(seats[0].seatKind, 'ENT_LAN');
  });

  it('does not duplicate a seat the bridge already mirrored', async () => {
    assert.equal((await post(machine(serviceToken))).statusCode, 201);
    const again = await post(machine(serviceToken));
    assert.equal(again.statusCode, 201, again.body);
    assert.equal((JSON.parse(again.body) as { movements: number }).movements, 0);
    const count = db.prepare('SELECT COUNT(*) AS n FROM aero_movements').get() as { n: number };
    assert.equal(count.n, 1);
  });

  it('verifying a token does not mark it used, and a rejected body leaves it untouched', async () => {
    const readUsed = () =>
      (db.prepare('SELECT last_used_at FROM aero_service_tokens WHERE name = ?').get('agente-in-situ') as { last_used_at: string | null })
        .last_used_at;
    assert.equal(verifyServiceToken(db, serviceToken, STOCK_SNAPSHOT_INGEST_SCOPE).ok, true);
    assert.equal(readUsed(), null);
    const invalid = { ...BODY, balances: [{ productCode: '005000', productName: 'X', estQua: 10 }] };
    assert.equal((await post(machine(serviceToken), invalid)).statusCode, 400);
    assert.equal(readUsed(), null);
    assert.equal((await post(machine(serviceToken))).statusCode, 201);
    assert.ok(readUsed());
  });

  it('commits nothing when the movements insert fails after the snapshot rows were written', async () => {
    db.exec(`CREATE TRIGGER fail_movement BEFORE INSERT ON aero_movements
      WHEN NEW.product_code = 'FALHA'
      BEGIN SELECT RAISE(ABORT, 'movement rejected'); END`);
    try {
      const payload = {
        ...BODY,
        movements: [{ ...BODY.movements[0], productCode: 'FALHA' }],
      };
      const res = await post(machine(serviceToken), payload);
      assert.ok(res.statusCode >= 500, res.body);
      for (const table of ['aero_stock_snapshots', 'aero_stock_balances', 'aero_stock_lots', 'aero_movements']) {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
        assert.equal(row.n, 0, `${table} must stay empty after a partial failure`);
      }
      const tokenRow = db
        .prepare('SELECT last_used_at FROM aero_service_tokens WHERE name = ?')
        .get('agente-in-situ') as { last_used_at: string | null };
      assert.equal(tokenRow.last_used_at, null);
    } finally {
      db.exec('DROP TRIGGER fail_movement');
    }
  });

  it('hashes the raw JSON bytes as they arrive, not a re-serialized body', async () => {
    const raw = `${JSON.stringify(BODY, null, 2)}\n`;
    const expected = createHash('sha256').update(raw, 'utf8').digest('hex');
    const normalized = createHash('sha256').update(JSON.stringify(JSON.parse(raw))).digest('hex');
    assert.notEqual(expected, normalized);
    const res = await app.inject({
      method: 'POST',
      url: '/api/integration/aero/stock-snapshots',
      headers: { ...machine(serviceToken), 'content-type': 'application/json' },
      payload: raw,
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((JSON.parse(res.body) as { rawHash: string }).rawHash, expected);
  });

  it('rate limits one token after its budget and leaves other tokens alone', async () => {
    const small = { capturedAt: BODY.capturedAt, balances: [BODY.balances[0]] };
    for (let i = 0; i < 30; i += 1) {
      expectStatus(await post(machine(serviceToken), small), 201);
    }
    const limited = await post(machine(serviceToken), small);
    assert.equal(limited.statusCode, 429, limited.body);
    assert.equal((JSON.parse(limited.body) as { code: string }).code, 'AERO_STOCK_INGEST_RATE_LIMITED');
    assert.ok(limited.headers['retry-after']);
    const other = createServiceToken(db, { name: 'otro-agente' }).token;
    assert.equal((await post(machine(other), small)).statusCode, 201);
  });

  it('marks the token as used', async () => {
    const before = db.prepare('SELECT last_used_at FROM aero_service_tokens WHERE name = ?').get('agente-in-situ') as { last_used_at: string | null };
    assert.equal(before.last_used_at, null);
    assert.equal((await post(machine(serviceToken))).statusCode, 201);
    const after = db.prepare('SELECT last_used_at FROM aero_service_tokens WHERE name = ?').get('agente-in-situ') as { last_used_at: string | null };
    assert.ok(after.last_used_at);
  });
});
