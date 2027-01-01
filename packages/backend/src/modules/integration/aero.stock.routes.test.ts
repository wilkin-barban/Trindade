import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildTestApp, type TestFixtures } from '../../test-helper.js';
import { recordStockSnapshot } from './aero.stock.service.js';

/**
 * La lectura del saldo espejado por la ruta, con las cifras de la captura del 2026-12-30.
 *
 * Lo que se afirma aquí es el contrato que la web consume: el saldo de un producto por su código
 * exacto del ERP (sin quitar el relleno de ceros), la correspondencia explícita con el catálogo, el
 * listado valorado con el total del ERP, los lotes con
 * su suma y los movimientos del día etiquetados como asientos ENT_LAN. Las cifras son las que el
 * ERP devolvió en la ventana de la captura, así que ruta y dataset quedan atados por el mismo test.
 */
describe('Aero stock balance routes', () => {
  let app: import('fastify').FastifyInstance;
  let db: import('better-sqlite3').Database;
  let fixtures: TestFixtures;
  let workerToken: string;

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
  });

  const auth = () => ({ authorization: `Bearer ${workerToken}` });

  function seed() {
    recordStockSnapshot(db, {
      source: 'seed_capture',
      capturedAt: '2026-12-30T11:26:00.000Z',
      balances: [
        { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', unit: 'UN', estQua: 5591, estOut: 0, avgCost: 7.5 },
        { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', unit: 'UN', saldo: 8336 },
      ],
      lots: [
        { productCode: '005000', lotCode: '10', lotType: 'P', quantity: 100, balance: 100, madeOn: '2021-10-19', expiresOn: '2021-10-19' },
        { productCode: '005000', lotCode: '220124', lotType: 'P', quantity: 50, balance: 50, madeOn: '2021-10-19', expiresOn: '2021-10-19' },
      ],
    });
  }

  it('answers 401 without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances' });
    assert.equal(res.statusCode, 401);
  });

  it('answers an empty reading, not zeros, before any snapshot exists', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances', headers: auth() });
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { snapshot: unknown; balances: unknown[]; matches: unknown[] };
    assert.equal(body.snapshot, null);
    assert.deepEqual(body.balances, []);
    assert.deepEqual(body.matches, []);
  });

  it('serves the latest balances with the snapshot provenance and synced_at', async () => {
    seed();
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances', headers: auth() });
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as {
      snapshot: { source: string; capturedAt: string; syncedAt: string };
      balances: { productCode: string; saldo: number; valuedTotal: number | null }[];
      matches: { productCode: string; productName: string; status: string; catalogCode: string | null }[];
    };
    assert.equal(body.snapshot.source, 'seed_capture');
    assert.equal(body.snapshot.capturedAt, '2026-12-30T11:26:00.000Z');
    assert.ok(body.snapshot.syncedAt.length > 0);
    const headline = body.balances.find((row) => row.productCode === '005000');
    assert.equal(headline?.saldo, 5591);
    assert.equal(headline?.valuedTotal, 41932.5);
    // Sin correspondencia comercial aprobada, el saldo no se atribuye a un producto del catálogo.
    assert.deepEqual(
      body.matches.map((match) => ({ productCode: match.productCode, status: match.status, catalogCode: match.catalogCode })),
      [
        { productCode: '000084', status: 'unmatched', catalogCode: null },
        { productCode: '005000', status: 'unmatched', catalogCode: null },
      ],
    );
  });

  it('serves one ERP product by its exact code and 404s an unpadded or unknown one', async () => {
    seed();
    const exact = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances/005000', headers: auth() });
    assert.equal(exact.statusCode, 200, exact.body);
    assert.equal((JSON.parse(exact.body) as { balance: { saldo: number } }).balance.saldo, 5591);
    const unpadded = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances/5000', headers: auth() });
    assert.equal(unpadded.statusCode, 404);
    const missing = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-balances/999999', headers: auth() });
    assert.equal(missing.statusCode, 404);
  });

  it('serves the valued listing with the ERP total', async () => {
    seed();
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-listing', headers: auth() });
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { listing: { productCode: string }[]; totalValue: number };
    assert.equal(body.listing[0].productCode, '005000');
    assert.equal(body.totalValue, 41932.5);
  });

  it('serves the lots of a product with their summed balance', async () => {
    seed();
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-lots?code=5000', headers: auth() });
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { lots: unknown[]; totalBalance: number };
    assert.equal(body.lots.length, 2);
    assert.equal(body.totalBalance, 150);
    const noCode = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-lots', headers: auth() });
    assert.equal(noCode.statusCode, 400);
  });

  it('serves the day movements labeled as ENT_LAN seats and requires a real date', async () => {
    db.prepare(
      `INSERT INTO aero_movements (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
       VALUES ('2026-12-30', 37184, '001047', 'MASSA PARA PASTEL ROLO 2 KG', 162, '2026-12-30', 'WILKIN', 'E', '2026-12-30T11:26:00.000Z')`,
    ).run();
    const res = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-movements?date=2026-12-30', headers: auth() });
    assert.equal(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { seatKind: string; movements: { entLan: number; seatKind: string }[] };
    assert.equal(body.seatKind, 'ENT_LAN');
    assert.equal(body.movements[0].entLan, 37184);
    assert.equal(body.movements[0].seatKind, 'ENT_LAN');
    const bad = await app.inject({ method: 'GET', url: '/api/integration/aero/stock-movements?date=30-12-2026', headers: auth() });
    assert.equal(bad.statusCode, 400);
  });
});
