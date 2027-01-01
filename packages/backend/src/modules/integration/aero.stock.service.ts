import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  STOCK_ERP_LINKS,
  resolveStockBalanceMatches,
  type StockBalanceMatch,
  type StockErpLink,
  erpCodeKey,
} from '../stock/stock.catalog.js';

/**
 * El saldo del ERP, espejado: la lectura que el módulo de estoque compara contra el conteo físico.
 *
 * El ERP guarda el saldo en SALDOESTOQUE y lo calcula como EST_QUA − EST_OUT; su propia pantalla
 * «Consulta Saldo» lo dice en el SQL (`Coalesce(EST_QUA,0) − Coalesce(EST_OUT,0) As SALDO`). Este
 * servicio guarda cada lectura como una instantánea con procedencia — cabecera con el momento de la
 * lectura, su origen y el hash del payload crudo — y las filas tal como el ERP las devolvió. El
 * servidor deriva el saldo de los componentes cuando la lectura los trae; una lectura que solo trae
 * el saldo ya calculado (la consulta de saldo de la captura del 2026-12-30) lo guarda como vino, con
 * los componentes en NULL, porque inventar el reparto sería inventar el dato.
 *
 * Es un espejo de solo lectura: nada de lo que hay aquí escribe en el ERP, y el ERP sigue siendo la
 * autoridad. La última instantánea es la que vale; las anteriores quedan como historial de lecturas.
 */

export type StockSnapshotSource = 'seed_capture' | 'in_situ_agent';

export interface StockBalanceInput {
  productCode: string;
  productName: string;
  unit?: string | null;
  estQua?: number | null;
  estOut?: number | null;
  /** Solo para lecturas que ya traen el saldo calculado y no sus componentes. */
  saldo?: number | null;
  avgCost?: number | null;
  valuedTotal?: number | null;
}

export interface StockLotInput {
  productCode: string;
  lotCode: string;
  lotType?: string | null;
  quantity?: number | null;
  balance?: number | null;
  madeOn?: string | null;
  expiresOn?: string | null;
}

export interface StockSnapshotHeader {
  id: number;
  source: StockSnapshotSource;
  rawHash: string | null;
  capturedAt: string;
  syncedAt: string;
  balanceRows: number;
  lotRows: number;
}

export interface StockBalance {
  productCode: string;
  productName: string;
  unit: string | null;
  estQua: number | null;
  estOut: number | null;
  saldo: number;
  avgCost: number | null;
  valuedTotal: number | null;
}

export interface StockLot {
  productCode: string;
  lotCode: string;
  lotType: string | null;
  quantity: number | null;
  balance: number | null;
  madeOn: string | null;
  expiresOn: string | null;
}

export interface StockMovementSeat {
  entLan: number;
  productCode: string;
  productDesc: string;
  quantity: number;
  entryDate: string;
  operatorName: string;
  movementType: 'E' | 'S';
  syncedAt: string;
  /** El asiento es un ENT_LAN del ERP: el espejo lo copia, no lo crea. */
  seatKind: 'ENT_LAN';
}

interface SnapshotRow {
  id: number;
  source: StockSnapshotSource;
  raw_hash: string | null;
  captured_at: string;
  synced_at: string;
  balance_rows: number;
  lot_rows: number;
}

interface BalanceRow {
  product_code: string;
  product_name: string;
  unit: string | null;
  est_qua: number | null;
  est_out: number | null;
  saldo: number;
  avg_cost: number | null;
  valued_total: number | null;
}

interface LotRow {
  product_code: string;
  lot_code: string;
  lot_type: string | null;
  quantity: number | null;
  balance: number | null;
  made_on: string | null;
  expires_on: string | null;
}

export function stockBalanceTablesExist(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'aero_stock_snapshots'")
    .get() as { name: string } | undefined;
  return row !== undefined;
}

/** El saldo de una fila: derivado de los componentes, o el que la lectura ya traía calculado. */
export function deriveSaldo(balance: StockBalanceInput): number {
  if (typeof balance.estQua === 'number' && typeof balance.estOut === 'number') {
    return balance.estQua - balance.estOut;
  }
  if (typeof balance.saldo === 'number') return balance.saldo;
  throw new Error(
    `balance for ${balance.productCode} carries neither components (estQua/estOut) nor a saldo`,
  );
}

/** El total valorado del ERP: costo medio × cantidad en existencia (EST_QUA), no × saldo. */
export function deriveValuedTotal(balance: StockBalanceInput): number | null {
  if (typeof balance.valuedTotal === 'number') return balance.valuedTotal;
  if (typeof balance.avgCost === 'number' && typeof balance.estQua === 'number') {
    return balance.avgCost * balance.estQua;
  }
  return null;
}

export function recordStockSnapshot(
  db: Database.Database,
  input: {
    source: StockSnapshotSource;
    capturedAt: string;
    balances: readonly StockBalanceInput[];
    lots?: readonly StockLotInput[];
    rawHash?: string | null;
    /** El payload crudo del que se derivó la lectura; su hash queda en la cabecera si no viene uno. */
    rawPayload?: unknown;
  },
): { snapshotId: number; rawHash: string | null } {
  const lots = input.lots ?? [];
  const rawHash =
    input.rawHash ??
    (input.rawPayload !== undefined
      ? createHash('sha256').update(JSON.stringify(input.rawPayload)).digest('hex')
      : null);
  const syncedAt = new Date().toISOString();

  const snapshotId = db
    .transaction(() => {
      const header = db
        .prepare(
          `INSERT INTO aero_stock_snapshots (source, raw_hash, captured_at, synced_at, balance_rows, lot_rows)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(input.source, rawHash, input.capturedAt, syncedAt, input.balances.length, lots.length);
      const id = Number(header.lastInsertRowid);

      const insertBalance = db.prepare(
        `INSERT INTO aero_stock_balances
           (snapshot_id, product_code, product_name, unit, est_qua, est_out, saldo, avg_cost, valued_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const balance of input.balances) {
        insertBalance.run(
          id,
          balance.productCode,
          balance.productName,
          balance.unit ?? null,
          balance.estQua ?? null,
          balance.estOut ?? null,
          deriveSaldo(balance),
          balance.avgCost ?? null,
          deriveValuedTotal(balance),
        );
      }

      const insertLot = db.prepare(
        `INSERT INTO aero_stock_lots
           (snapshot_id, product_code, lot_code, lot_type, quantity, balance, made_on, expires_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const lot of lots) {
        insertLot.run(
          id,
          lot.productCode,
          lot.lotCode,
          lot.lotType ?? null,
          lot.quantity ?? null,
          lot.balance ?? null,
          lot.madeOn ?? null,
          lot.expiresOn ?? null,
        );
      }
      return id;
    })
    .immediate();
  return { snapshotId, rawHash };
}

function headerFromRow(row: SnapshotRow): StockSnapshotHeader {
  return {
    id: row.id,
    source: row.source,
    rawHash: row.raw_hash,
    capturedAt: row.captured_at,
    syncedAt: row.synced_at,
    balanceRows: row.balance_rows,
    lotRows: row.lot_rows,
  };
}

export function latestStockSnapshot(db: Database.Database): StockSnapshotHeader | null {
  const row = db
    .prepare('SELECT * FROM aero_stock_snapshots ORDER BY id DESC LIMIT 1')
    .get() as SnapshotRow | undefined;
  return row ? headerFromRow(row) : null;
}

function balanceFromRow(row: BalanceRow): StockBalance {
  return {
    productCode: row.product_code,
    productName: row.product_name,
    unit: row.unit,
    estQua: row.est_qua,
    estOut: row.est_out,
    saldo: row.saldo,
    avgCost: row.avg_cost,
    valuedTotal: row.valued_total,
  };
}

export function listLatestStockBalances(
  db: Database.Database,
): { snapshot: StockSnapshotHeader | null; balances: StockBalance[] } {
  const snapshot = latestStockSnapshot(db);
  if (!snapshot) return { snapshot: null, balances: [] };
  const rows = db
    .prepare('SELECT * FROM aero_stock_balances WHERE snapshot_id = ? ORDER BY product_code')
    .all(snapshot.id) as BalanceRow[];
  return { snapshot, balances: rows.map(balanceFromRow) };
}

/** La última lectura con cada saldo resuelto contra el catálogo local por correspondencia explícita. */
export function listLatestStockBalancesWithMatches(
  db: Database.Database,
  links: readonly StockErpLink[] = STOCK_ERP_LINKS,
): { snapshot: StockSnapshotHeader | null; balances: StockBalance[]; matches: StockBalanceMatch[] } {
  const { snapshot, balances } = listLatestStockBalances(db);
  return { snapshot, balances, matches: resolveStockBalanceMatches(balances, links) };
}

/**
 * Un saldo por el código exacto del producto en el ERP. No quita el relleno de ceros: `5000` y
 * `005000` son códigos distintos, y el catálogo local se cruza sólo con STOCK_ERP_LINKS.
 */
export function stockBalanceForCode(
  db: Database.Database,
  code: string,
): { snapshot: StockSnapshotHeader | null; balance: StockBalance | null } {
  const { snapshot, balances } = listLatestStockBalances(db);
  if (!snapshot) return { snapshot: null, balance: null };
  const exact = code.trim();
  const balance = balances.find((row) => row.productCode.trim() === exact) ?? null;
  return { snapshot, balance };
}

/** El listado valorado de la última lectura: saldo × costo medio, del mayor total al menor. */
export function listStockValuedListing(
  db: Database.Database,
): { snapshot: StockSnapshotHeader | null; listing: StockBalance[]; totalValue: number } {
  const { snapshot, balances } = listLatestStockBalances(db);
  const listing = [...balances].sort((a, b) => (b.valuedTotal ?? 0) - (a.valuedTotal ?? 0));
  const totalValue = listing.reduce((sum, row) => sum + (row.valuedTotal ?? 0), 0);
  return { snapshot, listing, totalValue };
}

export function listStockLots(
  db: Database.Database,
  code: string,
): { snapshot: StockSnapshotHeader | null; lots: StockLot[]; totalBalance: number } {
  const snapshot = latestStockSnapshot(db);
  if (!snapshot) return { snapshot: null, lots: [], totalBalance: 0 };
  const key = erpCodeKey(code);
  const rows = (db
    .prepare('SELECT * FROM aero_stock_lots WHERE snapshot_id = ? ORDER BY lot_code')
    .all(snapshot.id) as LotRow[]).filter((row) => erpCodeKey(row.product_code) === key);
  const lots: StockLot[] = rows.map((row) => ({
    productCode: row.product_code,
    lotCode: row.lot_code,
    lotType: row.lot_type,
    quantity: row.quantity,
    balance: row.balance,
    madeOn: row.made_on,
    expiresOn: row.expires_on,
  }));
  const totalBalance = lots.reduce((sum, lot) => sum + (lot.balance ?? 0), 0);
  return { snapshot, lots, totalBalance };
}

/**
 * Los movimientos de un día para el módulo de estoque son los asientos ENT_LAN que el espejo de
 * movimientos ya guarda: se leen de `aero_movements` y se etiquetan como lo que son, asientos del
 * ERP, para que ninguna pantalla los presente como movimientos propios de Trindade.
 */
export function listStockMovements(db: Database.Database, date: string): StockMovementSeat[] {
  const rows = db
    .prepare(
      `SELECT ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at
         FROM aero_movements
        WHERE movement_date = ?
        ORDER BY ent_lan, id`,
    )
    .all(date) as {
    ent_lan: number;
    product_code: string;
    product_desc: string;
    quantity: number;
    entry_date: string;
    operator_name: string;
    movement_type: 'E' | 'S';
    synced_at: string;
  }[];
  return rows.map((row) => ({
    entLan: row.ent_lan,
    productCode: row.product_code,
    productDesc: row.product_desc,
    quantity: row.quantity,
    entryDate: row.entry_date,
    operatorName: row.operator_name,
    movementType: row.movement_type,
    syncedAt: row.synced_at,
    seatKind: 'ENT_LAN' as const,
  }));
}
