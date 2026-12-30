/**
 * El saldo del ERP, tal como lo guarda el espejo de saldos (`aero_stock_*` en el backend).
 *
 * Hasta ahora la pantalla de estoque comparaba el conteo físico contra el movimiento neto del día
 * del espejo de movimientos, porque era lo único que el espejo sabía. El saldo real — EST_QUA −
 * EST_OUT de SALDOESTOQUE — vive en otra lectura, con su propio `syncedAt`: esta es la forma de esa
 * lectura en el cliente y el lector defensivo que la valida, en el mismo estilo que
 * `readAeroMovementsSnapshot`. Una respuesta que no tiene esta forma no es un saldo en cero: es que
 * todavía no hay lectura, y la pantalla lo muestra como pendiente.
 */

export interface AeroStockBalance {
  productCode: string;
  productName: string;
  unit: string | null;
  estQua: number | null;
  estOut: number | null;
  saldo: number;
  avgCost: number | null;
  valuedTotal: number | null;
}

export interface AeroStockBalances {
  snapshotId: number;
  source: string;
  capturedAt: string;
  syncedAt: string;
  balances: AeroStockBalance[];
  /** Por la clave sin relleno de ceros: el ERP escribe `005000` y el catálogo `5000`. */
  byCodeKey: Map<string, AeroStockBalance>;
}

export function stockCodeKey(code: string): string {
  return code.trim().replace(/^0+/, '') || '0';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function readAeroStockBalances(payload: unknown): AeroStockBalances | null {
  if (!isRecord(payload) || !isRecord(payload.snapshot) || !Array.isArray(payload.balances)) {
    return null;
  }
  const snapshot = payload.snapshot;
  if (
    typeof snapshot.id !== 'number' ||
    typeof snapshot.capturedAt !== 'string' ||
    typeof snapshot.syncedAt !== 'string'
  ) {
    return null;
  }
  const balances: AeroStockBalance[] = [];
  for (const raw of payload.balances) {
    if (!isRecord(raw) || typeof raw.productCode !== 'string' || typeof raw.saldo !== 'number') {
      return null;
    }
    balances.push({
      productCode: raw.productCode,
      productName: typeof raw.productName === 'string' ? raw.productName : raw.productCode,
      unit: typeof raw.unit === 'string' ? raw.unit : null,
      estQua: numberOrNull(raw.estQua),
      estOut: numberOrNull(raw.estOut),
      saldo: raw.saldo,
      avgCost: numberOrNull(raw.avgCost),
      valuedTotal: numberOrNull(raw.valuedTotal),
    });
  }
  return {
    snapshotId: snapshot.id,
    source: typeof snapshot.source === 'string' ? snapshot.source : '',
    capturedAt: snapshot.capturedAt,
    syncedAt: snapshot.syncedAt,
    balances,
    byCodeKey: new Map(balances.map((balance) => [stockCodeKey(balance.productCode), balance])),
  };
}
