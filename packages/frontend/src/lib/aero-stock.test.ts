import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readAeroStockBalances } from './aero-stock';

const snapshot = {
  id: 7,
  source: 'in_situ_agent',
  capturedAt: '2026-12-30T13:00:00.000Z',
  syncedAt: '2026-12-30T13:00:05.000Z',
};

const matched = (productCode: string, productName: string, catalogCode: string) => ({
  productCode,
  productName,
  status: 'matched',
  catalogCode,
});

const unmatched = (productCode: string, productName: string) => ({
  productCode,
  productName,
  status: 'unmatched',
  catalogCode: null,
});

describe('readAeroStockBalances', () => {
  it('lee una lectura válida y la indexa por el código de catálogo que resolvió el backend', () => {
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
      matches: [matched('005000', 'MASSA PARA PASTEL ROLO 1 KG', '5000')],
    });
    assert.ok(reading);
    assert.equal(reading.snapshotId, 7);
    assert.equal(reading.source, 'in_situ_agent');
    assert.equal(reading.syncedAt, snapshot.syncedAt);
    assert.equal(reading.byCatalogCode.get('5000')?.saldo, 5579);
    assert.equal(reading.byCatalogCode.get('5000')?.estQua, 5591);
    assert.equal(reading.byCatalogCode.has('005000'), false);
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
      matches: [matched('001047', 'MASSA PARA PASTEL ROLO 2 KG', '1047')],
    });
    assert.ok(reading);
    assert.deepEqual(reading.byCatalogCode.get('1047'), {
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
      matches: [matched('000084', '000084', '84')],
    });
    assert.equal(reading?.byCatalogCode.get('84')?.productName, '000084');
  });

  it('no indexa ninguna de las cinco parejas en colisión cuando el backend las declara sin vincular', () => {
    const reading = readAeroStockBalances({
      snapshot,
      balances: [
        { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG', saldo: 500 },
        { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G', saldo: 8336 },
        { productCode: '001047', productName: 'MASSA CASEIRA 500G', saldo: 10 },
        { productCode: '001192', productName: 'MASSA TRADICIONAL 500G', saldo: 20 },
        { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG', saldo: 5579 },
      ],
      matches: [
        unmatched('000039', 'MASSA TRADICIONAL 1KG'),
        unmatched('000084', 'MASSA PARA PASTEL DISCO 500G'),
        unmatched('001047', 'MASSA CASEIRA 500G'),
        unmatched('001192', 'MASSA TRADICIONAL 500G'),
        unmatched('005000', 'MASSA PARA PASTEL ROLO 1 KG'),
      ],
    });
    assert.ok(reading);
    assert.equal(reading.byCatalogCode.size, 0);
    for (const code of ['39', '84', '1047', '1192', '5000']) {
      assert.equal(reading.byCatalogCode.has(code), false);
    }
  });

  it('no atribuye un saldo ambiguo ni acepta una correspondencia que apunte a un saldo inexistente', () => {
    const ambiguous = readAeroStockBalances({
      snapshot,
      balances: [{ productCode: '000039', productName: 'MASSA TRADICIONAL 1KG', saldo: 500 }],
      matches: [{ productCode: '000039', productName: 'MASSA TRADICIONAL 1KG', status: 'ambiguous', catalogCode: null }],
    });
    assert.equal(ambiguous?.byCatalogCode.size, 0);

    const missingBalance = readAeroStockBalances({
      snapshot,
      balances: [],
      matches: [matched('005000', 'MASSA PARA PASTEL ROLO 1 KG', '5000')],
    });
    assert.equal(missingBalance, null);
  });

  it('devuelve null cuando la respuesta no tiene la forma de una lectura o de sus correspondencias', () => {
    assert.equal(readAeroStockBalances(null), null);
    assert.equal(readAeroStockBalances({ balances: [] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: 'no' }), null);
    assert.equal(readAeroStockBalances({ snapshot: { id: 1 }, balances: [] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [{ productCode: '005000' }] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [{ saldo: 1 }] }), null);
    assert.equal(
      readAeroStockBalances({ snapshot, balances: [{ productCode: '005000', saldo: '5' }] }),
      null,
    );
    const balance = { productCode: '005000', productName: 'MASSA', saldo: 5 };
    assert.equal(readAeroStockBalances({ snapshot, balances: [balance] }), null);
    assert.equal(readAeroStockBalances({ snapshot, balances: [balance], matches: 'no' }), null);
    assert.equal(
      readAeroStockBalances({
        snapshot,
        balances: [balance],
        matches: [{ productCode: '005000', productName: 'MASSA', status: 'unknown', catalogCode: null }],
      }),
      null,
    );
    assert.equal(
      readAeroStockBalances({
        snapshot,
        balances: [balance],
        matches: [{ productCode: '005000', productName: 'MASSA', status: 'matched', catalogCode: null }],
      }),
      null,
    );
    assert.equal(
      readAeroStockBalances({
        snapshot,
        balances: [balance],
        matches: [
          matched('005000', 'MASSA', '5000'),
          matched('005000', 'MASSA', '5000'),
        ],
      }),
      null,
    );
  });
});
