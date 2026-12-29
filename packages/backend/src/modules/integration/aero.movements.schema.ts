import { z } from 'zod';

export const AERO_MOVEMENTS_ERROR_CODES = {
  INVALID_DATE_FORMAT: 'INVALID_DATE_FORMAT',
  INVALID_MOVEMENTS: 'INVALID_MOVEMENTS',
  NOT_MIGRATED: 'AERO_MOVEMENTS_NOT_MIGRATED',
  PROVENANCE_REQUIRED: 'AERO_MOVEMENTS_PROVENANCE_REQUIRED',
  RAW_INVALID: 'AERO_MOVEMENTS_RAW_INVALID',
  ATTEMPT_NOT_FOUND: 'AERO_MOVEMENTS_ATTEMPT_NOT_FOUND',
  ATTEMPT_EXPIRED: 'AERO_MOVEMENTS_ATTEMPT_EXPIRED',
  ATTEMPT_CONFLICT: 'AERO_MOVEMENTS_ATTEMPT_CONFLICT',
  ATTEMPT_FORBIDDEN: 'AERO_MOVEMENTS_ATTEMPT_FORBIDDEN',
} as const;

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');
export const AeroMovementSideSchema = z.enum(['E', 'S']);
export const AeroAttemptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const AeroMovementItemSchema = z.object({
  ent_lan: z.number().int().positive(),
  product_code: z.string().trim().min(1).max(32),
  product_desc: z.string().trim().min(1).max(160),
  quantity: z.number().finite().min(0).max(1_000_000),
  entry_date: dateOnly,
  operator_name: z.string().trim().min(1).max(120),
  movement_type: AeroMovementSideSchema,
}).strict();

/** Snapshot transformado legacy: ya no se acepta; se describe sólo para rechazarlo con código claro. */
export const AeroMovementsLegacyBodySchema = z.object({
  date: dateOnly,
  movements: z.array(AeroMovementItemSchema).max(1000),
}).strict();

export const AeroMovementsReadAttemptBodySchema = z.object({
  date: dateOnly,
  sides: z.array(AeroMovementSideSchema).min(1).max(2),
}).strict();

export const AeroMovementsReadAttemptResponseSchema = z.object({
  attemptId: AeroAttemptIdSchema,
  date: dateOnly,
  sides: z.array(AeroMovementSideSchema).min(1).max(2),
  endpoint: z.literal('movimentoitem?_method=PATCH'),
  payloadBodies: z.array(z.string()).min(1).max(2),
  expiresAt: z.string(),
}).strict();

export const AeroMovementsFromTicketBodySchema = z.object({
  attemptId: AeroAttemptIdSchema,
}).strict();

export const AeroMovementsFromReadAttemptBodySchema = z.object({
  attemptId: AeroAttemptIdSchema,
  rawResult: z.unknown().refine((value) => value !== undefined, { message: 'rawResult is required' }),
}).strict();

export const AeroMovementSchema = AeroMovementItemSchema.extend({
  synced_at: z.string(),
  owner_user_id: z.number().int().positive().nullable(),
  owner_status: z.enum(['active', 'inactive', 'missing']),
  first_snapshot_id: z.number().int().positive().nullable(),
  last_snapshot_id: z.number().int().positive().nullable(),
  source_kind: z.enum(['bridge_ticket', 'android_read_attempt']).nullable(),
  source_attempt_id: z.string().nullable(),
  source_at: z.string().nullable(),
}).strict();

export const AeroMovementsListResponseSchema = z.object({
  date: dateOnly,
  movements: z.array(AeroMovementSchema),
}).strict();

export const AeroMovementsSavedResponseSchema = z.object({
  saved: z.number().int().min(0),
  skipped: z.number().int().min(0),
  massas: z.number().int().min(0),
  insumos: z.number().int().min(0),
  snapshotId: z.number().int().positive(),
  sourceKind: z.enum(['bridge_ticket', 'android_read_attempt']),
  attemptId: AeroAttemptIdSchema,
  date: dateOnly,
  sides: z.array(AeroMovementSideSchema).min(1).max(2),
}).strict();

export type AeroMovementItemInput = z.infer<typeof AeroMovementItemSchema>;
// Compatibilidad de nombres internos; el body legacy ya no es una vía de escritura.
export type AeroMovementsBodyInput = z.infer<typeof AeroMovementsLegacyBodySchema>;
export const AeroMovementsBodySchema = AeroMovementsLegacyBodySchema;
