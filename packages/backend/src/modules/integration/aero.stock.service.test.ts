import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  deriveSaldo,
  deriveValuedTotal,
  listLatestStockBalances,
  listStockLots,
  listStockMovements,
  listStockValuedListing,
  recordStockSnapshot,
  stockBalanceForCode,
} from './aero.stock.service.js';

/**
 * El saldo espejado, contra la base que el servicio realmente escribe.
 *
 * Las cifras de la cabecera son las de la captura del ERP del 2026-12-30 (producto 005000, MASSA
 * PARA PASTEL ROLO 1 KG): EST_QUA 5591, EST_OUT 0, costo medio 7,5 y total valorado 41.932,50 —
 * 7,5 × 5591, el mismo producto que el ERP imprime en su listado. Si la fórmula o el total se
 * desvían de esas cifras, el test lo caza con los números del ERP delante, no con unos inventados.
 */
function freshDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(readFileSync(join(import.meta.dirname, '../../db/schema.sql'), 'utf8'));
  db.exec(readFileSync(join(import.meta.dirname, '../../db/seed.sql'), 'utf8'));
  return db;
}

const CAPTURED_AT = '2026-12-30T11:26:00.000Z';

function seedCapture(db: Database.Database) {
  return recordStockSnapshot(db, {
    source: 'seed_capture',
    capturedAt: CAPTURED_AT,
    balances: [
      {
        productCode: '005000',
        productName: 'MASSA PARA PASTEL ROLO 1 KG',
        unit: 'UN',
        estQua: 5591,
        estOut: 0,
        avgCost: 7.5,
      },
      { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', unit: 'UN', saldo: 8336 },
      { productCode: '000039', productName: 'MASSA PARA PASTEL DISCO 200G', unit: 'UN', saldo: 1180 },
    ],
    lots: [
      { productCode: '005000', lotCode: '10', lotType: 'P', quantity: 100, balance: 100, madeOn: '2021-10-19', expiresOn: '2021-10-19' },
      { productCode: '005000', lotCode: '220124', lotType: 'P', quantity: 50, balance: 50, madeOn: '2021-10-19', expiresOn: '2021-10-19' },
      { productCode: '005000', lotCode: '250124', lotType: 'P', quantity: 640, balance: 640, madeOn: '2024-01-25', expiresOn: '2024-04-23' },
    ],
    rawPayload: { fixture: 'captura-2026-12-30' },
  });
}

describe('the saldo derivation', () => {
  it('derives saldo as EST_QUA − EST_OUT when the reading carries both components', () => {
    assert.strictEqual(deriveSaldo({ productCode: '005000', productName: 'X', estQua: 5591, estOut: 0 }), 5591);
    assert.strictEqual(deriveSaldo({ productCode: '005000', productName: 'X', estQua: 100, estOut: 30 }), 70);
  });

  it('keeps the saldo a reading already calculated when it carries no components', () => {
    assert.strictEqual(deriveSaldo({ productCode: '000084', productName: 'X', saldo: 8336 }), 8336);
  });

  it('refuses a balance with neither components nor saldo instead of inventing one', () => {
    assert.throws(() => deriveSaldo({ productCode: '000068', productName: 'X' }));
  });

  it('values a balance as average cost × EST_QUA, the product the ERP prints in its listing', () => {
    assert.strictEqual(
      deriveValuedTotal({ productCode: '005000', productName: 'X', estQua: 5591, estOut: 0, avgCost: 7.5 }),
      41932.5,
    );
    assert.strictEqual(
      deriveValuedTotal({ productCode: '005000', productName: 'X', estQua: 5591, avgCost: 7.5, valuedTotal: 1 }),
      1,
    );
    assert.strictEqual(deriveValuedTotal({ productCode: '000084', productName: 'X', saldo: 8336 }), null);
  });
});

describe('a recorded stock snapshot', () => {
  it('stores the header with provenance and the balances with their derived figures', () => {
    const db = freshDb();
    const { snapshotId, rawHash } = seedCapture(db);
    assert.ok(snapshotId > 0);
    assert.match(rawHash ?? '', /^[0-9a-f]{64}$/);

    const { snapshot, balances } = listLatestStockBalances(db);
    assert.strictEqual(snapshot?.source, 'seed_capture');
    assert.strictEqual(snapshot?.capturedAt, CAPTURED_AT);
    assert.strictEqual(snapshot?.balanceRows, 3);
    assert.strictEqual(snapshot?.lotRows, 3);
    assert.strictEqual(balances.length, 3);

    const headline = balances.find((row) => row.productCode === '005000');
    assert.deepStrictEqual(headline, {
      productCode: '005000',
      productName: 'MASSA PARA PASTEL ROLO 1 KG',
      unit: 'UN',
      estQua: 5591,
      estOut: 0,
      saldo: 5591,
      avgCost: 7.5,
      valuedTotal: 41932.5,
    });
    const saldoOnly = balances.find((row) => row.productCode === '000084');
    assert.strictEqual(saldoOnly?.saldo, 8336);
    assert.strictEqual(saldoOnly?.estQua, null);
    assert.strictEqual(saldoOnly?.estOut, null);
    db.close();
  });

  it('answers an ERP product only by its exact ERP code, never by stripping zero padding', () => {
    const db = freshDb();
    seedCapture(db);
    assert.strictEqual(stockBalanceForCode(db, '005000').balance?.saldo, 5591);
    assert.strictEqual(stockBalanceForCode(db, '5000').balance, null);
    assert.strictEqual(stockBalanceForCode(db, '000084').balance?.saldo, 8336);
    assert.strictEqual(stockBalanceForCode(db, '84').balance, null);
    assert.strictEqual(stockBalanceForCode(db, '999999').balance, null);
    db.close();
  });

  it('orders the valued listing by total and sums only the valued rows', () => {
    const db = freshDb();
    seedCapture(db);
    const { listing, totalValue } = listStockValuedListing(db);
    assert.strictEqual(listing[0].productCode, '005000');
    assert.strictEqual(totalValue, 41932.5);
    db.close();
  });

  it('sums the lot balances of a product from the same snapshot', () => {
    const db = freshDb();
    seedCapture(db);
    const { lots, totalBalance } = listStockLots(db, '5000');
    assert.strictEqual(lots.length, 3);
    assert.strictEqual(totalBalance, 790);
    assert.strictEqual(listStockLots(db, '000084').lots.length, 0);
    db.close();
  });

  it('reads a later snapshot instead of the first one', () => {
    const db = freshDb();
    seedCapture(db);
    recordStockSnapshot(db, {
      source: 'in_situ_agent',
      capturedAt: '2026-12-30T12:00:00.000Z',
      balances: [{ productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', estQua: 5500, estOut: 10 }],
    });
    const { snapshot, balances } = listLatestStockBalances(db);
    assert.strictEqual(snapshot?.source, 'in_situ_agent');
    assert.strictEqual(balances.length, 1);
    assert.strictEqual(balances[0].saldo, 5490);
    db.close();
  });
});

describe('the day movements for stock', () => {
  it('labels the mirrored seats as ENT_LAN seats of the ERP', () => {
    const db = freshDb();
    db.prepare(
      `INSERT INTO aero_movements (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
       VALUES ('2026-12-30', 37184, '001047', 'MASSA PARA PASTEL ROLO 2 KG', 162, '2026-12-30', 'WILKIN', 'E', ?)`,
    ).run(CAPTURED_AT);
    const movements = listStockMovements(db, '2026-12-30');
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].seatKind, 'ENT_LAN');
    assert.strictEqual(movements[0].entLan, 37184);
    assert.strictEqual(listStockMovements(db, '2026-12-29').length, 0);
    db.close();
  });
});
