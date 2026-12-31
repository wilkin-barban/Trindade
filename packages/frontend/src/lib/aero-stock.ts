/**
 * El saldo del ERP, tal como lo guarda el espejo de saldos (`aero_stock_*` en el backend).
 *
 * El backend resuelve la identidad comercial entre el catálogo local y el código del ERP mediante
 * correspondencias explícitas y devuelve una `match` por saldo (`matched`, `unmatched` o
 * `ambiguous`). El cliente no quita ceros ni supone equivalencias: sólo indexa los saldos que el
 * backend marcó `matched`, por el `catalogCode` exacto que resolvió. Una respuesta sin esa forma no
 * es un saldo en cero: es que todavía no hay lectura, y la pantalla lo muestra como pendiente.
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

export type AeroStockMatchStatus = 'matched' | 'unmatched' | 'ambiguous';

export interface AeroStockMatch {
  productCode: string;
  productName: string;
  status: AeroStockMatchStatus;
  catalogCode: string | null;
}

export interface AeroStockBalances {
  snapshotId: number;
  source: string;
  capturedAt: string;
  syncedAt: string;
  balances: AeroStockBalance[];
  matches: AeroStockMatch[];
  /** Sólo los saldos con correspondencia aprobada, por código exacto del catálogo local. */
  byCatalogCode: Map<string, AeroStockBalance>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isMatchStatus(value: unknown): value is AeroStockMatchStatus {
  return value === 'matched' || value === 'unmatched' || value === 'ambiguous';
}

export function readAeroStockBalances(payload: unknown): AeroStockBalances | null {
  if (
    !isRecord(payload) ||
    !isRecord(payload.snapshot) ||
    !Array.isArray(payload.balances) ||
    !Array.isArray(payload.matches)
  ) {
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

  const balancesByProductCode = new Map(balances.map((balance) => [balance.productCode, balance]));
  const matches: AeroStockMatch[] = [];
  const byCatalogCode = new Map<string, AeroStockBalance>();
  for (const raw of payload.matches) {
    if (
      !isRecord(raw) ||
      typeof raw.productCode !== 'string' ||
      typeof raw.productName !== 'string' ||
      !isMatchStatus(raw.status)
    ) {
      return null;
    }
    const catalogCode = raw.catalogCode;
    if (raw.status === 'matched') {
      if (typeof catalogCode !== 'string' || catalogCode.trim() === '') return null;
    } else if (catalogCode !== null) {
      return null;
    }
    const balance = balancesByProductCode.get(raw.productCode);
    if (!balance) return null;
    matches.push({
      productCode: raw.productCode,
      productName: raw.productName,
      status: raw.status,
      catalogCode: raw.status === 'matched' ? catalogCode : null,
    });
    if (raw.status === 'matched' && typeof catalogCode === 'string') {
      if (byCatalogCode.has(catalogCode)) return null;
      byCatalogCode.set(catalogCode, balance);
    }
  }

  return {
    snapshotId: snapshot.id,
    source: typeof snapshot.source === 'string' ? snapshot.source : '',
    capturedAt: snapshot.capturedAt,
    syncedAt: snapshot.syncedAt,
    balances,
    matches,
    byCatalogCode,
  };
}
