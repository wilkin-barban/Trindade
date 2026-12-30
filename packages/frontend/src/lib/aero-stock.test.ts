import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readAeroStockBalances, stockCodeKey } from './aero-stock';

const snapshot = {
  id: 7,
  source: 'in_situ_agent',
  capturedAt: '2026-12-30T13:00:00.000Z',
  syncedAt: '2026-12-30T13:00:05.000Z',
};

describe('stockCodeKey', () => {
  it('quita ceros a la izquierda y espacios, como el catálogo del backend', () => {
    assert.equal(stockCodeKey('  005000 '), '5000');
    assert.equal(stockCodeKey('5000'), '5000');
    assert.equal(stockCodeKey('000'), '0');
    assert.equal(stockCodeKey(''), '0');
  });
});

describe('readAeroStockBalances', () => {
  it('lee una lectura válida y la indexa por la clave sin ceros', () => {
    const reading = readAeroStockBalances({
      snapshot,
      balances: [
        {
          productCode: '005000',
          productName: 'MASSA PARA PASTEL ROLO 1 KG',
          unit: 'UN',
          estQua: 5591,
          estOut: 12,
          saldo: 5579,
          avgCost: 7.5,
          valuedTotal: 41932.5,
        },
      ],
    });
    assert.ok(reading);
    assert.equal(reading.snapshotId, 7);
    assert.equal(reading.source, 'in_situ_agent');
    assert.equal(reading.syncedAt, snapshot.syncedAt);
    assert.equal(reading.byCodeKey.get('5000')?.saldo, 5579);
    assert.equal(reading.byCodeKey.get('5000')?.estQua, 5591);
  });

  it('normaliza los campos opcionales ausentes o inválidos sin inventar números', () => {
    const reading = readAeroStockBalances({
      snapshot: { id: 1, capturedAt: snapshot.capturedAt, syncedAt: snapshot.syncedAt },
      balances: [
        {
          productCode: '001047',
          productName: 'MASSA PARA PASTEL ROLO 2 KG',
          unit: 7,
          estQua: Number.NaN,
          saldo: 0,
          avgCost: 'caro',
        },
      ],
    });
    assert.ok(reading);
    assert.deepEqual(reading.byCodeKey.get('1047'), {
      productCode: '001047',
      productName: 'MASSA PARA PASTEL ROLO 2 KG',
      unit: null,
      estQua: null,
      estOut: null,
      saldo: 0,
      avgCost: null,
      valuedTotal: null,
    });
    assert.equal(reading.source, '');
  });

  it('cae al código como nombre cuando el producto no trae nombre utilizable', () => {
    const reading = readAeroStockBalances({
      snapshot,
      balances: [{ productCode: '000084', saldo: 8336 }],
    });
    assert.equal(reading?.byCodeKey.get('84')?.productName, '000084');
  });

  it('devuelve null cuando la respuesta no tiene la forma de una lectura', () => {
    assert.equal(readAeroStockBalances(null), null);
    assert.equal(readAeroStockBalances({ balances: [] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: 'no' }), null);
    assert.equal(readAeroStockBalances({ snapshot: { id: 1 }, balances: [] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [{ productCode: '005000' }] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [{ saldo: 1 }] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [{ productCode: '005000', saldo: '5' }] }), null);
  });
});
