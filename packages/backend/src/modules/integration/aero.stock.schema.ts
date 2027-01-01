import { z } from 'zod';

/**
 * Los contratos del saldo espejado del ERP.
 *
 * La lectura es por JWT, como el resto del espejo; la ingesta de la etapa del agente in situ tendrá
 * su propio esquema y su credencial de máquina, y no comparte nada con estos esquemas de consulta.
 */
export const AERO_STOCK_ERROR_CODES = {
  INVALID_CODE: 'AERO_STOCK_INVALID_CODE',
  INVALID_DATE_FORMAT: 'AERO_STOCK_INVALID_DATE_FORMAT',
  NOT_MIGRATED: 'AERO_STOCK_NOT_MIGRATED',
  NOT_FOUND: 'AERO_STOCK_BALANCE_NOT_FOUND',
} as const;

export const StockCodeParamSchema = z.object({
  code: z.string().trim().min(1).max(32),
});

export const StockLotsQuerySchema = z.object({
  code: z.string().trim().min(1).max(32),
});

export const StockMovementsQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
});

/** La cabecera de una lectura de saldos, tal como la sirve la lectura. */
export const AeroStockSnapshotHeaderSchema = z.object({
  id: z.number().int().positive(),
  source: z.enum(['seed_capture', 'in_situ_agent']),
  rawHash: z.string().nullable(),
  capturedAt: z.string(),
  syncedAt: z.string(),
  balanceRows: z.number().int().min(0),
  lotRows: z.number().int().min(0),
});

export const AeroStockBalanceSchema = z.object({
  productCode: z.string(),
  productName: z.string(),
  unit: z.string().nullable(),
  estQua: z.number().nullable(),
  estOut: z.number().nullable(),
  saldo: z.number(),
  avgCost: z.number().nullable(),
  valuedTotal: z.number().nullable(),
});

export const AeroStockBalanceMatchSchema = z.object({
  productCode: z.string(),
  productName: z.string(),
  status: z.enum(['matched', 'unmatched', 'ambiguous']),
  catalogCode: z.string().nullable(),
});

export const AeroStockBalancesResponseSchema = z.object({
  snapshot: AeroStockSnapshotHeaderSchema.nullable(),
  balances: z.array(AeroStockBalanceSchema),
  matches: z.array(AeroStockBalanceMatchSchema),
});

export const AeroStockBalanceResponseSchema = z.object({
  snapshot: AeroStockSnapshotHeaderSchema.nullable(),
  balance: AeroStockBalanceSchema,
});

export const AeroStockListingResponseSchema = z.object({
  snapshot: AeroStockSnapshotHeaderSchema.nullable(),
  listing: z.array(AeroStockBalanceSchema),
  totalValue: z.number(),
});

export const AeroStockLotSchema = z.object({
  productCode: z.string(),
  lotCode: z.string(),
  lotType: z.string().nullable(),
  quantity: z.number().nullable(),
  balance: z.number().nullable(),
  madeOn: z.string().nullable(),
  expiresOn: z.string().nullable(),
});

export const AeroStockLotsResponseSchema = z.object({
  snapshot: AeroStockSnapshotHeaderSchema.nullable(),
  code: z.string(),
  lots: z.array(AeroStockLotSchema),
  totalBalance: z.number(),
});

export const AeroStockMovementSeatSchema = z.object({
  entLan: z.number().int(),
  productCode: z.string(),
  productDesc: z.string(),
  quantity: z.number(),
  entryDate: z.string(),
  operatorName: z.string(),
  movementType: z.enum(['E', 'S']),
  syncedAt: z.string(),
  seatKind: z.literal('ENT_LAN'),
});

export const AeroStockMovementsResponseSchema = z.object({
  date: z.string(),
  seatKind: z.literal('ENT_LAN'),
  movements: z.array(AeroStockMovementSeatSchema),
});
