import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveStockBalanceMatches, type StockErpLink } from './stock.catalog.js';

/**
 * La identidad comercial entre el catálogo local y el saldo del ERP.
 *
 * Los códigos del ERP llevan seis dígitos (`000039`) y los del catálogo no (`39`). Sin una
 * correspondencia explícita aprobada, ningún saldo se asigna a un producto local: las cinco
 * parejas de abajo fijan ese comportamiento fail-closed (sin fila, todo queda `unmatched`; con
 * una fila de descripción equivocada, también). La única equivalencia válida es una fila
 * explícita local→ERP que además confirme la descripción del asiento del ERP.
 */
describe('ERP stock identity links', () => {
  const erpPairs = [
    { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG' },
    { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G' },
    { productCode: '001047', productName: 'MASSA CASEIRA 500G' },
    { productCode: '001192', productName: 'MASSA TRADICIONAL 500G' },
    { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG' },
  ];

  it('keeps all five ERP codes unmatched when no explicit correspondence is approved', () => {
    const matches = resolveStockBalanceMatches(erpPairs);
    assert.deepEqual(
      matches.map((match) => ({ productCode: match.productCode, status: match.status, catalogCode: match.catalogCode })),
      erpPairs.map((pair) => ({ productCode: pair.productCode, status: 'unmatched', catalogCode: null })),
    );
  });

  it('validates the ERP description before accepting an approved correspondence', () => {
    const wrongTarget: StockErpLink = {
      catalogCode: '39',
      erpCode: '000039',
      erpName: 'MASSA DISCO 200G',
    };
    const [wrong] = resolveStockBalanceMatches([erpPairs[0]], [wrongTarget]);
    assert.equal(wrong.status, 'unmatched');
    assert.equal(wrong.catalogCode, null);
  });

  it('matches an approved local→ERP correspondence whose description matches the ERP row', () => {
    const approved: StockErpLink = {
      catalogCode: '1047',
      erpCode: '001047',
      erpName: 'MASSA PARA PASTEL ROLO 2 KG',
    };
    const [match] = resolveStockBalanceMatches(
      [{ productCode: '001047', productName: '  massa para pastel rolo 2 kg ' }],
      [approved],
    );
    assert.equal(match.status, 'matched');
    assert.equal(match.catalogCode, '1047');
  });

  it('reports an ambiguous correspondence when one ERP code resolves to more than one catalog product', () => {
    const duplicated: StockErpLink[] = [
      { catalogCode: '84', erpCode: '000084', erpName: 'MASSA PARA PASTEL DISCO 500G' },
      { catalogCode: '1045', erpCode: '000084', erpName: 'MASSA PARA PASTEL DISCO 500G' },
    ];
    const [match] = resolveStockBalanceMatches([erpPairs[1]], duplicated);
    assert.equal(match.status, 'ambiguous');
    assert.equal(match.catalogCode, null);
  });

  it('reports ambiguous when two ERP rows would feed the same catalog product', () => {
    const links: StockErpLink[] = [
      { catalogCode: '1047', erpCode: '001047', erpName: 'MASSA ROLO 2KG' },
      { catalogCode: '1047', erpCode: '001048', erpName: 'MASSA ROLO 2KG' },
    ];
    const matches = resolveStockBalanceMatches(
      [
        { productCode: '001047', productName: 'MASSA ROLO 2KG' },
        { productCode: '001048', productName: 'MASSA ROLO 2KG' },
      ],
      links,
    );
    assert.deepEqual(matches.map((match) => match.status), ['ambiguous', 'ambiguous']);
    assert.deepEqual(matches.map((match) => match.catalogCode), [null, null]);
  });

  it('rejects a correspondence to a catalog code that does not exist or a row with no link', () => {
    const links: StockErpLink[] = [{ catalogCode: '9999', erpCode: '009999', erpName: 'PRODUTO FANTASMA' }];
    const matches = resolveStockBalanceMatches(
      [
        { productCode: '009999', productName: 'PRODUTO FANTASMA' },
        { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG' },
      ],
      links,
    );
    assert.deepEqual(matches.map((match) => match.status), ['unmatched', 'unmatched']);
  });
});
