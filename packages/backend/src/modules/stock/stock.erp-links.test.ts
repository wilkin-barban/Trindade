import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  STOCK_CATALOG,
  STOCK_ERP_LINKS,
  findStockProduct,
  resolveStockBalanceMatches,
  type StockErpLink,
} from './stock.catalog.js';

/**
 * La identidad comercial entre el catálogo local y el saldo del ERP.
 *
 * Los códigos del ERP llevan seis dígitos (`000039`) y los del catálogo no (`39`). Sin una
 * correspondencia explícita aprobada, ningún saldo se asigna a un producto local, y una fila
 * cuya descripción no coincide con la lectura también falla cerrada. La tabla aprobada
 * (`STOCK_ERP_LINKS`) se construyó desde el maestro real del ERP; las cinco parejas de abajo
 * fijan la frontera: las descripciones reales enlazan y las inventadas por el simulador de la
 * auditoría (000039/001047/001192) quedan `unmatched`.
 */
describe('ERP stock identity links', () => {
  const erpPairs = [
    { productCode: '000039', productName: 'MASSA TRADICIONAL 1KG' },
    { productCode: '000084', productName: 'MASSA PARA PASTEL DISCO 500G' },
    { productCode: '001047', productName: 'MASSA CASEIRA 500G' },
    { productCode: '001192', productName: 'MASSA TRADICIONAL 500G' },
    { productCode: '005000', productName: 'MASSA PARA PASTEL ROLO 1 KG' },
  ];

  it('resolves the five audit pairs against the populated table: real ERP descriptions match, invented ones do not', () => {
    // Las parejas traen las descripciones del catálogo inventado del simulador para
    // 000039/001047/001192 (no coinciden con el maestro real y quedan `unmatched`) y las
    // descripciones reales del ERP para 000084/005000 (coinciden y enlazan).
    const matches = resolveStockBalanceMatches(erpPairs);
    assert.deepEqual(
      matches.map((match) => ({ productCode: match.productCode, status: match.status, catalogCode: match.catalogCode })),
      [
        { productCode: '000039', status: 'unmatched', catalogCode: null },
        { productCode: '000084', status: 'matched', catalogCode: '84' },
        { productCode: '001047', status: 'unmatched', catalogCode: null },
        { productCode: '001192', status: 'unmatched', catalogCode: null },
        { productCode: '005000', status: 'matched', catalogCode: '5000' },
      ],
    );
  });

  it('populates one link per catalog product, each resolving matched against its own ERP row', () => {
    assert.equal(STOCK_ERP_LINKS.length, STOCK_CATALOG.length);
    assert.equal(new Set(STOCK_ERP_LINKS.map((link) => link.erpCode)).size, STOCK_ERP_LINKS.length);
    assert.equal(new Set(STOCK_ERP_LINKS.map((link) => link.catalogCode)).size, STOCK_ERP_LINKS.length);
    for (const link of STOCK_ERP_LINKS) {
      assert.ok(findStockProduct(link.catalogCode), `catalog code ${link.catalogCode} exists`);
      const [match] = resolveStockBalanceMatches([
        { productCode: link.erpCode, productName: link.erpName },
      ]);
      assert.equal(match.status, 'matched', `${link.erpCode} resolves matched`);
      assert.equal(match.catalogCode, link.catalogCode);
    }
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
