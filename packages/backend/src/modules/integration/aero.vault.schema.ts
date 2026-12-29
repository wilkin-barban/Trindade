import { z } from 'zod';

/** Formas y códigos del cofre ERP y de sus tickets de puente de un solo uso. */

export const AERO_VAULT_ERROR_CODES = {
  NOT_CONFIGURED: 'AERO_VAULT_NOT_CONFIGURED',
  INVALID_SETTINGS: 'AERO_VAULT_INVALID_SETTINGS',
  PASSWORD_REQUIRED: 'AERO_VAULT_PASSWORD_REQUIRED',
} as const;
export type AeroVaultErrorCode = (typeof AERO_VAULT_ERROR_CODES)[keyof typeof AERO_VAULT_ERROR_CODES];

export const AERO_BRIDGE_ERROR_CODES = {
  INVALID_ACTION: 'AERO_BRIDGE_INVALID_ACTION',
  INVALID_PAYLOADS: 'AERO_BRIDGE_INVALID_PAYLOADS',
  INVALID_CALLBACK: 'AERO_BRIDGE_INVALID_CALLBACK',
  INVALID_DESTINATION: 'AERO_BRIDGE_INVALID_DESTINATION',
  FORBIDDEN: 'AERO_BRIDGE_FORBIDDEN',
  NOT_FOUND: 'AERO_BRIDGE_NOT_FOUND',
  ALREADY_SENT: 'AERO_BRIDGE_ALREADY_SENT',
  IN_FLIGHT: 'AERO_BRIDGE_IN_FLIGHT',
  UNCERTAIN: 'AERO_BRIDGE_UNCERTAIN',
} as const;
export type AeroBridgeErrorCode = (typeof AERO_BRIDGE_ERROR_CODES)[keyof typeof AERO_BRIDGE_ERROR_CODES];

export const AERO_TICKET_ERROR_CODES = {
  MISSING: 'AERO_TICKET_MISSING',
  NOT_FOUND: 'AERO_TICKET_NOT_FOUND',
  UNUSABLE: 'AERO_TICKET_UNUSABLE',
  TOO_LARGE: 'AERO_TICKET_TOO_LARGE',
  RESULT_NOT_FOUND: 'AERO_TICKET_RESULT_NOT_FOUND',
  RESULT_CONFLICT: 'AERO_TICKET_RESULT_CONFLICT',
  RESULT_NOT_REDEEMED: 'AERO_TICKET_RESULT_NOT_REDEEMED',
  RESULT_EXPIRED: 'AERO_TICKET_RESULT_EXPIRED',
  INVALID_DESTINATION: 'AERO_BRIDGE_INVALID_DESTINATION',
} as const;
export type AeroTicketErrorCode = (typeof AERO_TICKET_ERROR_CODES)[keyof typeof AERO_TICKET_ERROR_CODES];

export interface AeroVaultError { code: string; message: string }

export const AERO_VAULT_URL_MAX_LENGTH = 2048;
export const AERO_VAULT_USERNAME_MAX_LENGTH = 64;
export const AERO_VAULT_PASSWORD_MAX_LENGTH = 256;

export const AeroVaultSettingsBodySchema = z.object({
  wsUrl: z.string().max(AERO_VAULT_URL_MAX_LENGTH),
  username: z.string().max(AERO_VAULT_USERNAME_MAX_LENGTH),
  // Contraseña de cuenta actual del Administrador (Fase 3). La ruta la exige y
  // la verifica; el servicio la ignora y nunca la guarda ni la devuelve.
  current_password: z.string().min(1).max(256).optional(),
  password: z.string().max(AERO_VAULT_PASSWORD_MAX_LENGTH).optional(),
}).strict();
export type AeroVaultSettingsBody = z.infer<typeof AeroVaultSettingsBodySchema>;

/** Admin coloca/cambia la credencial ERP de un trabajador: host fijado por servidor. */
export const AeroAdminVaultSettingsBodySchema = z.object({
  username: z.string().trim().min(1).max(AERO_VAULT_USERNAME_MAX_LENGTH),
  password: z.string().max(AERO_VAULT_PASSWORD_MAX_LENGTH).optional(),
  current_password: z.string().min(1).max(256),
}).strict();
export type AeroAdminVaultSettingsBody = z.infer<typeof AeroAdminVaultSettingsBodySchema>;

export const AERO_BRIDGE_ACTIONS = ['entrada', 'entrada_lote', 'saida', 'movimentos', 'test'] as const;
export type AeroBridgeActionName = (typeof AERO_BRIDGE_ACTIONS)[number];
export const AeroBridgeActionSchema = z.enum(AERO_BRIDGE_ACTIONS);
export function isBridgeAction(value: string): value is AeroBridgeActionName {
  return (AERO_BRIDGE_ACTIONS as readonly string[]).includes(value);
}

export const AERO_BRIDGE_MAX_SERIALIZED_BYTES = 32 * 1024;
export const AERO_BRIDGE_RESULT_MAX_BYTES = 2 * 1024 * 1024;

const PositiveIdSchema = z.number().int().positive();
const AttemptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CallbackPathSchema = z.string().min(1).max(AERO_VAULT_URL_MAX_LENGTH).optional();

/**
 * Intención discriminada de POST /bridge-tickets.
 *
 * No existe payloads: producto, cantidad, operador y fecha salen de filas locales o de
 * la fecha/lados validados por el servidor. Claves de otra acción se rechazan por strict.
 */
export const AeroBridgeTicketBodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('entrada'),
    launchGroups: z.array(z.array(PositiveIdSchema).min(1).max(64)).length(1),
    previousAttemptId: AttemptIdSchema.optional(),
    callbackPath: CallbackPathSchema,
  }).strict(),
  z.object({
    action: z.literal('entrada_lote'),
    launchGroups: z.array(z.array(PositiveIdSchema).min(1).max(64)).min(2).max(8),
    previousAttemptId: AttemptIdSchema.optional(),
    callbackPath: CallbackPathSchema,
  }).strict(),
  z.object({
    action: z.literal('saida'),
    movementId: PositiveIdSchema,
    itemIds: z.array(PositiveIdSchema).min(1).max(8),
    previousAttemptId: AttemptIdSchema.optional(),
    callbackPath: CallbackPathSchema,
  }).strict(),
  z.object({
    action: z.literal('movimentos'),
    date: DateOnlySchema,
    sides: z.array(z.enum(['E', 'S'])).min(1).max(2),
    callbackPath: CallbackPathSchema,
  }).strict(),
  z.object({
    action: z.literal('test'),
    callbackPath: CallbackPathSchema,
    // Probar valores escritos antes de guardar: efímeros, con reauth propia,
    // solo contra el host fijado y sin crear movimiento. Sin esto se prueba
    // la credencial guardada en el cofre propio, sin mostrarla.
    testCredential: z.object({
      username: z.string().trim().min(1).max(64),
      password: z.string().min(1).max(256),
      current_password: z.string().min(1).max(256),
    }).strict().optional(),
    // Admin prueba la credencial guardada de un trabajador sin verla: reauth
    // admin en el cuerpo y ticket efímero; el valor nunca vuelve al navegador.
    targetUserId: PositiveIdSchema.optional(),
    current_password: z.string().min(1).max(256).optional(),
  }).strict().refine(
    (body) => body.targetUserId === undefined || body.testCredential !== undefined || body.current_password !== undefined,
    { message: 'targetUserId requires admin reauth' },
  ),
]);

export type AeroBridgeTicketBody = z.infer<typeof AeroBridgeTicketBodySchema>;
export type AeroBridgeTicketRequest = AeroBridgeTicketBody;

export function parseAeroBridgeTicketRequest(
  raw: unknown,
): { ok: true; request: AeroBridgeTicketRequest } | { ok: false; code: string } {
  const action = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).action
    : undefined;
  if (typeof action !== 'string' || !isBridgeAction(action.trim())) {
    return { ok: false, code: AERO_BRIDGE_ERROR_CODES.INVALID_ACTION };
  }
  const parsed = AeroBridgeTicketBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: AERO_BRIDGE_ERROR_CODES.INVALID_PAYLOADS };
  return { ok: true, request: parsed.data };
}

export const AeroBridgeTicketResultBodySchema = z.object({
  data: z.unknown().refine((val) => val !== undefined, { message: 'data is required' }),
}).strict();
export type AeroBridgeTicketResultBody = z.infer<typeof AeroBridgeTicketResultBodySchema>;

export const AeroBridgeTicketResultResponseSchema = z.object({
  ok: z.literal(true),
  attemptId: AttemptIdSchema.nullable(),
  snapshotId: z.number().int().positive().nullable(),
}).strict();

export const AeroBridgeTicketLastResultResponseSchema = z.object({
  data: z.unknown(),
  attemptId: AttemptIdSchema,
  action: AeroBridgeActionSchema,
}).strict();
export type AeroBridgeTicketLastResultResponse = z.infer<typeof AeroBridgeTicketLastResultResponseSchema>;

export const AeroBridgeStepSchema = z.object({
  url: z.string().min(1),
  method: z.literal('POST'),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  bodies: z.array(z.string()).optional(),
}).strict();
export type AeroBridgeStep = z.infer<typeof AeroBridgeStepSchema>;

export const AeroBridgeEnvelopeSchema = z.object({
  attemptId: AttemptIdSchema.nullable(),
  url: z.string().min(1),
  method: z.literal('POST'),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  bodies: z.array(z.string()).optional(),
  callback: z.string().min(1),
  resultUrl: z.string().min(1),
  steps: z.array(AeroBridgeStepSchema).optional(),
}).strict();
export type AeroBridgeEnvelopeContract = z.infer<typeof AeroBridgeEnvelopeSchema>;

/** Borrado del cofre: también es un cambio de credencial, con la misma reautenticación. */
export const AeroVaultSettingsDeleteBodySchema = z.object({
  current_password: z.string().min(1).max(256),
}).strict();
export type AeroVaultSettingsDeleteBody = z.infer<typeof AeroVaultSettingsDeleteBodySchema>;
