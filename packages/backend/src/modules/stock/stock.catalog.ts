/**
 * The catalogue the counting is done against, transcribed from the list the plant handed over.
 *
 * It lives in code and not in a table because it describes the product, not the count: a row of
 * `stock_counts` records what was counted on a day, and it keeps the name and the boxes-per-box of that
 * moment, so a change to this list tomorrow cannot rewrite what a count said yesterday.
 */
export type StockCategory = 'Terceirizados' | 'Massas';

export interface StockProduct {
  code: string;
  name: string;
  unitsPerBox: number;
  category: StockCategory;
}

export const TERCEIRIZADOS: readonly StockProduct[] = [
  { code: '1667', name: 'BATATA EXTRA FINA', unitsPerBox: 20, category: 'Terceirizados' },
  { code: '1567', name: 'BATATA PALHA 400G', unitsPerBox: 25, category: 'Terceirizados' },
  { code: '1566', name: 'BATATA PALHA 80G', unitsPerBox: 25, category: 'Terceirizados' },
  { code: '1461', name: 'BRINQUEDO GELADO', unitsPerBox: 100, category: 'Terceirizados' },
  { code: '787', name: 'CANUDO', unitsPerBox: 30, category: 'Terceirizados' },
  { code: '1438', name: 'NHOQUE 1 kg', unitsPerBox: 20, category: 'Terceirizados' },
  { code: '1436', name: 'NHOQUE 400g', unitsPerBox: 42, category: 'Terceirizados' },
  { code: '1236', name: 'PÃO PICANTE', unitsPerBox: 10, category: 'Terceirizados' },
  { code: '1237', name: 'PÃO TRADICIONAL', unitsPerBox: 10, category: 'Terceirizados' },
  { code: '1595', name: 'PÃO CALABRESA', unitsPerBox: 10, category: 'Terceirizados' },
  { code: '1591', name: 'PIZZA FAMILIA 200g', unitsPerBox: 20, category: 'Terceirizados' },
  { code: '107', name: 'PIZZA KIT 160g', unitsPerBox: 20, category: 'Terceirizados' },
  { code: '1753', name: '150g - PIZZA KIT', unitsPerBox: 20, category: 'Terceirizados' },
  { code: '1800', name: 'PIZZA BROTINHO 55G', unitsPerBox: 50, category: 'Terceirizados' },
  { code: '2108', name: 'QUEIJO RALADO', unitsPerBox: 25, category: 'Terceirizados' },
];

export const MASSAS: readonly StockProduct[] = [
  { code: '1045', name: 'MASSA CASEIRA', unitsPerBox: 10, category: 'Massas' },
  { code: '39', name: 'MASSA DISCO 200G', unitsPerBox: 10, category: 'Massas' },
  { code: '60', name: 'MASSA DISCO 400G', unitsPerBox: 20, category: 'Massas' },
  { code: '84', name: 'MASSA DISCO 500G', unitsPerBox: 20, category: 'Massas' },
  { code: '91', name: 'MASSA LASANHA 500G', unitsPerBox: 20, category: 'Massas' },
  { code: '1192', name: 'MASSA QUADRADA', unitsPerBox: 15, category: 'Massas' },
  { code: '5000', name: 'MASSA ROLO 1KG', unitsPerBox: 10, category: 'Massas' },
  { code: '1047', name: 'MASSA ROLO 2KG', unitsPerBox: 6, category: 'Massas' },
  { code: '22', name: 'MASSA ROLO 500G', unitsPerBox: 15, category: 'Massas' },
  { code: '1616', name: 'MASSA TOKO', unitsPerBox: 10, category: 'Massas' },
];

export const STOCK_CATALOG: readonly StockProduct[] = [...TERCEIRIZADOS, ...MASSAS];

const BY_CODE = new Map(STOCK_CATALOG.map((product) => [product.code, product]));

export interface StockErpLink {
  /** Código del catálogo local. */
  catalogCode: string;
  /** Código exacto del producto en Aero32, con su relleno de seis dígitos. */
  erpCode: string;
  /** Descripción comercial que el ERP devuelve para ese código; se valida contra la lectura. */
  erpName: string;
}

/**
 * La correspondencia comercial aprobada entre el catálogo local y los productos del ERP.
 *
 * Las 25 filas se construyeron el 2027-01-01 solo con evidencia real: el maestro de productos
 * del tráfico Firebird del 2026-12-30 (el listado completo de PRODUTO de la sesión principal,
 * sentencia S008 de la lectura en detalle, cruzado con el dataset del frente de Estoque). Cada
 * fila exigió coincidencia de código (el del catálogo local con su relleno de seis dígitos) y de
 * producto: la descripción del ERP denota el mismo producto que el nombre local, que es su
 * forma corta; donde el maestro ofrecía otro candidato (embalajes, kits y presentaciones con
 * códigos propios), el código manda y la descripción confirma. Cinco filas (39, 84, 91, 1591 y
 * 5000) están además confirmadas por las consultas de saldo puntuales del dataset.
 *
 * La tabla explícita se mantiene porque normalizar por el entero sin validar la descripción es
 * una fragilidad latente: si un código colisionara mañana, el saldo se cruzaría sin que nadie
 * lo notara. La resolución sigue rechazando cualquier fila cuya descripción no coincida con la
 * lectura, así que una fila equivocada falla cerrada (`unmatched`), nunca muestra un saldo ajeno.
 */
export const STOCK_ERP_LINKS: readonly StockErpLink[] = [
  { catalogCode: '1667', erpCode: '001667', erpName: 'BATATA PALHA EXTRA FINA TRINDADE 220g' },
  { catalogCode: '1567', erpCode: '001567', erpName: 'BATATA PALHA TRINDADE 400G' },
  { catalogCode: '1566', erpCode: '001566', erpName: 'BATATA PALHA TRINDADE 80G' },
  { catalogCode: '1461', erpCode: '001461', erpName: 'BRINQUEDO GELADO 140 ML' },
  { catalogCode: '787', erpCode: '000787', erpName: 'CANUDO PARA RECHEAR TRINDADE 200 G' },
  { catalogCode: '1438', erpCode: '001438', erpName: 'NHOQUE DE BATATA TRINDADE 1 KG' },
  { catalogCode: '1436', erpCode: '001436', erpName: 'NHOQUE DE BATATA TRINDADE 400G' },
  { catalogCode: '1236', erpCode: '001236', erpName: 'PÃO DE ALHO TRINDADE 400G  PICANTE' },
  { catalogCode: '1237', erpCode: '001237', erpName: 'PÃO DE ALHO TRINDADE 400G  TRADICIONAL' },
  { catalogCode: '1595', erpCode: '001595', erpName: 'PÃO DE ALHO TRINDADE 400G  CALABRESA' },
  { catalogCode: '1591', erpCode: '001591', erpName: 'MASSA P PIZZA TRINDADE UNIT FAMILIA  200 G' },
  { catalogCode: '107', erpCode: '000107', erpName: 'MASSA P PIZZA KIT 160G' },
  { catalogCode: '1753', erpCode: '001753', erpName: '150g - MASSA PARA PIZZA KIT' },
  { catalogCode: '1800', erpCode: '001800', erpName: 'MASSA P PIZZA TRINDADE BROTINHO 55 G' },
  { catalogCode: '2108', erpCode: '002108', erpName: 'QUEIJO RALADO GROSSO TRINDADE 40G' },
  { catalogCode: '1045', erpCode: '001045', erpName: 'MASSA PARA PASTEL TRINDADE CASEIRA 1 KG' },
  { catalogCode: '39', erpCode: '000039', erpName: 'MASSA PARA PASTEL DISCO 200G' },
  { catalogCode: '60', erpCode: '000060', erpName: 'MASSA PARA PASTEL DISCO 400G' },
  { catalogCode: '84', erpCode: '000084', erpName: 'MASSA PARA PASTEL DISCO 500G' },
  { catalogCode: '91', erpCode: '000091', erpName: 'MASSA PARA LASANHA 500G' },
  { catalogCode: '1192', erpCode: '001192', erpName: 'MASSA PARA PASTEL QUADRADA 2 KG' },
  { catalogCode: '5000', erpCode: '005000', erpName: 'MASSA PARA PASTEL ROLO 1 KG' },
  { catalogCode: '1047', erpCode: '001047', erpName: 'MASSA PARA PASTEL ROLO 2 KG' },
  { catalogCode: '22', erpCode: '000022', erpName: 'MASSA PARA PASTEL ROLO 500G' },
  { catalogCode: '1616', erpCode: '001616', erpName: 'TOKO - MASSA PARA PASTEL ROLO 1 KG' },
];

export type StockBalanceMatchStatus = 'matched' | 'unmatched' | 'ambiguous';

export interface StockBalanceIdentity {
  productCode: string;
  productName: string;
}

export interface StockBalanceMatch extends StockBalanceIdentity {
  status: StockBalanceMatchStatus;
  catalogCode: string | null;
}

function descriptionKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

/**
 * Resuelve cada saldo del ERP contra el catálogo local usando sólo correspondencias explícitas.
 *
 * No quita ceros ni infiere equivalencias por código: un saldo sin fila aprobada o con una
 * descripción distinta queda `unmatched`; si más de una fila o más de un saldo apuntan al mismo
 * producto local, queda `ambiguous` y no se muestra ningún saldo.
 */
export function resolveStockBalanceMatches(
  balances: readonly StockBalanceIdentity[],
  links: readonly StockErpLink[] = STOCK_ERP_LINKS,
): StockBalanceMatch[] {
  const resolved = balances.map((balance): StockBalanceMatch => {
    const erpCode = balance.productCode.trim();
    const candidates = links.filter((link) => link.erpCode.trim() === erpCode);
    if (candidates.length > 1) {
      return { ...balance, status: 'ambiguous', catalogCode: null };
    }
    const link = candidates[0];
    if (!link) {
      return { ...balance, status: 'unmatched', catalogCode: null };
    }
    const catalogProduct = BY_CODE.get(link.catalogCode);
    if (!catalogProduct || descriptionKey(link.erpName) !== descriptionKey(balance.productName)) {
      return { ...balance, status: 'unmatched', catalogCode: null };
    }
    return { ...balance, status: 'matched', catalogCode: link.catalogCode };
  });

  const matchedByCatalog = new Map<string, number>();
  for (const match of resolved) {
    if (match.status === 'matched' && match.catalogCode) {
      matchedByCatalog.set(match.catalogCode, (matchedByCatalog.get(match.catalogCode) ?? 0) + 1);
    }
  }
  return resolved.map((match) =>
    match.status === 'matched' && match.catalogCode && (matchedByCatalog.get(match.catalogCode) ?? 0) > 1
      ? { ...match, status: 'ambiguous', catalogCode: null }
      : match,
  );
}

/**
 * The ERP pads product codes to six digits (`000084`); the catalogue writes them without padding (`84`).
 * The zeros are padding, not identity, so both sides are compared stripped only for the code-family
 * classification below; assigning an ERP balance or lot to a catalogue product uses STOCK_ERP_LINKS.
 */
export function erpCodeKey(code: string): string {
  return code.trim().replace(/^0+/, '') || '0';
}

const MASSA_CODES: ReadonlySet<string> = new Set(MASSAS.map((product) => erpCodeKey(product.code)));

/**
 * Whether a product code is one of the ten the plant produces.
 *
 * This is the only classification rule the app has: the ten codes in `MASSAS` are massas, every other code is
 * a supply -- flour, boxes, film, or a third-party product the plant resells. The description never decides;
 * an ERP seat whose label starts with "MASSA P PIZZA" is a supply when its code is not one of the ten.
 */
export function isMassa(code: string): boolean {
  return MASSA_CODES.has(erpCodeKey(code));
}

export function findStockProduct(code: string): StockProduct | undefined {
  return BY_CODE.get(code);
}
