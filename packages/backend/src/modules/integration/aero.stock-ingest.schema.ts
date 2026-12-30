import { z } from 'zod';

/**
 * El contrato de ingesta de saldos del agente in situ.
 *
 * El agente manda la lectura cruda: los componentes tal como el ERP los guarda (EST_QUA y EST_OUT
 * por separado) y nunca un saldo ya calculado — derivarlo es trabajo del servidor, para que la
 * fórmula viva en un solo sitio. Los objetos son estrictos: un campo que el servidor no conoce es
 * un agente hablando otro idioma, y se rechaza entero en vez de guardarse a medias.
 */
export const AERO_STOCK_INGEST_ERROR_CODES = {
  UNAUTHORIZED: 'AERO_STOCK_INGEST_UNAUTHORIZED',
  FORBIDDEN_SCOPE: 'AERO_STOCK_INGEST_FORBIDDEN_SCOPE',
  INVALID_SNAPSHOT: 'AERO_STOCK_INGEST_INVALID_SNAPSHOT',
  NOT_MIGRATED: 'AERO_STOCK_INGEST_NOT_MIGRATED',
  RATE_LIMITED: 'AERO_STOCK_INGEST_RATE_LIMITED',
} as const;

/** El único alcance que existe: publicar instantáneas de saldo. Nada más se concede con esta credencial. */
export const STOCK_SNAPSHOT_INGEST_SCOPE = 'stock_snapshots:ingest';

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

export const StockIngestBalanceSchema = z
  .object({
    productCode: z.string().trim().min(1).max(32),
    productName: z.string().trim().min(1).max(200),
    unit: z.string().trim().max(16).nullable().optional(),
    estQua: z.number(),
    estOut: z.number(),
    avgCost: z.number().nullable().optional(),
  })
  .strict();

export const StockIngestLotSchema = z
  .object({
    productCode: z.string().trim().min(1).max(32),
    lotCode: z.string().trim().min(1).max(64),
    lotType: z.string().trim().max(8).nullable().optional(),
    quantity: z.number().nullable().optional(),
    balance: z.number().nullable().optional(),
    madeOn: dateOnly.nullable().optional(),
    expiresOn: dateOnly.nullable().optional(),
  })
  .strict();

export const StockIngestMovementSchema = z
  .object({
    movementDate: dateOnly,
    entLan: z.number().int(),
    productCode: z.string().trim().min(1).max(32),
    productDesc: z.string().trim().min(1).max(200),
    quantity: z.number(),
    entryDate: dateOnly,
    operatorName: z.string().trim().min(1).max(120),
    movementType: z.enum(['E', 'S']),
  })
  .strict();

export const StockSnapshotIngestBodySchema = z
  .object({
    capturedAt: z.string().datetime(),
    balances: z.array(StockIngestBalanceSchema).min(1).max(5000),
    lots: z.array(StockIngestLotSchema).max(20000).optional(),
    movements: z.array(StockIngestMovementSchema).max(10000).optional(),
  })
  .strict();

export type StockSnapshotIngestBody = z.infer<typeof StockSnapshotIngestBodySchema>;

export const AeroStockIngestResponseSchema = z.object({
  snapshotId: z.number().int().positive(),
  balances: z.number().int().min(0),
  lots: z.number().int().min(0),
  movements: z.number().int().min(0),
  rawHash: z.string(),
});
