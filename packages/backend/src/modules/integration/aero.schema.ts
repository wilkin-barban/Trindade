import { z } from 'zod';

/**
 * Codes the integration endpoint answers with, so a client can branch on the reason rather than
 * on the sentence.
 */
export const AERO_ERROR_CODES = {
  INVALID_AERO_LOG: 'INVALID_AERO_LOG',
} as const;

export type AeroErrorCode = (typeof AERO_ERROR_CODES)[keyof typeof AERO_ERROR_CODES];

/**
 * Valid event types for the company Aero WebService integration audit trail.
 *
 * The canonical names are `launch_sync`, `read_history`, `test_connection`, `import`, `queue_rejected` and
 * `salida_sync`; both the web and the current Android client write them. The older `dispatch`, `sync` and
 * `test` aliases remain accepted only so an APK already in the field keeps writing. New clients must use the
 * canonical spelling.
 *
 * `salida_sync` is the baixa's own line, and it is deliberately not folded into `launch_sync`: a movement of
 * insumos leaving the plant posting to `/saidasitem` is a different operation from a masse entry posting to
 * `/entradasitem`, and a log that called both `launch_sync` would not let anybody tell them apart afterwards.
 *
 * The four `*_create`/`*_photo` events are the local half written by the API itself, after the row is already
 * stored: they record what the plant kept, not what the ERP answered. A reader that filtered the file by
 * `phase` would never see them, which is why they carry no phase at all.
 */
export const AeroLogEventSchema = z.enum([
  'test_connection',
  'launch_sync',
  'read_history',
  'dispatch',
  'sync',
  'test',
  'import',
  'queue_rejected',
  'salida_sync',
  'salida_create',
  'salida_photo',
  'report_create',
  'report_photo',
]);

/**
 * Operation phase: `requested` before sending and `result` upon server response or network outcome.
 * `response` is retained only for older clients; the Android client now writes `result`.
 */
export const AeroLogPhaseSchema = z.enum(['requested', 'result', 'response']);

/**
 * The app that authored the line. `bridge` and `shortcut` are transports the web uses, not other
 * apps, but they are kept as identities because that is what the log already knows how to say.
 */
export const AeroLogClientSchema = z.enum(['android', 'web', 'shortcut', 'bridge']);

/**
 * The identifier that pairs the lines of one attempt.
 *
 * Declared once because two transports carry it -- the audit body and the `X-Trindade-Attempt` header on
 * the routes that write their own refusal line -- and a second copy would drift.
 */
export const AeroLogAttemptSchema = z.string().min(1).max(64);

/**
 * Request body for appending an audit log event.
 * Marked strict to reject smuggled fields such as inline credentials or authorization headers.
 */
export const AeroLogBodySchema = z
  .object({
    event: AeroLogEventSchema,
    phase: AeroLogPhaseSchema.optional(),
    destinationUrl: z.string().min(1).max(2048),
    httpStatus: z.number().int().min(100).max(599).nullable().optional(),
    payload: z.unknown().optional(),
    response: z.string().max(4096).nullable().optional(),
    error: z.string().max(1024).nullable().optional(),
    launchId: z.number().int().positive().nullable().optional(),
    note: z.string().max(256).nullable().optional(),
    client: AeroLogClientSchema.optional(),
    attemptId: AeroLogAttemptSchema.optional(),
    durationMs: z.number().int().min(0).max(600_000).optional(),
    appVersion: z.string().min(1).max(32).optional(),
    buildNumber: z.number().int().min(0).max(2_000_000_000).optional(),
  })
  .strict();

/**
 * Success response envelope for the audit log endpoint.
 */
export const AeroLogResponseSchema = z
  .object({
    ok: z.literal(true),
  })
  .strict();

/**
 * Error response envelope carrying an explanatory message and machine-readable code.
 */
export const AeroErrorResponseSchema = z
  .object({
    error: z.string(),
    code: z.string(),
    details: z.unknown().optional(),
  })
  .strict();

export type AeroLogEvent = z.infer<typeof AeroLogEventSchema>;
export type AeroLogPhase = z.infer<typeof AeroLogPhaseSchema>;
export type AeroLogClient = z.infer<typeof AeroLogClientSchema>;
export type AeroLogBody = z.infer<typeof AeroLogBodySchema>;
export type AeroLogResponse = z.infer<typeof AeroLogResponseSchema>;

const PositiveIdSchema = z.number().int().positive();
export const AeroAttemptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** Intención Masas Android: cada grupo interno es un payload construido por el servidor. */
export const AeroDispatchClaimSchema = z.object({
  launchGroups: z.array(z.array(PositiveIdSchema).min(1).max(64)).min(1).max(8),
  previousAttemptId: AeroAttemptIdSchema.optional(),
}).strict();

export type AeroDispatchClaim = z.infer<typeof AeroDispatchClaimSchema>;

export const AeroDispatchClaimedSchema = z.object({
  attemptId: AeroAttemptIdSchema,
  claimed: z.array(z.number().int()),
  renewed: z.array(z.number().int()),
  expiresAt: z.string(),
  endpoint: z.literal('entradasitem'),
  payloadBodies: z.array(z.string()).min(1).max(8),
  date: z.string(),
  readAttemptId: AeroAttemptIdSchema,
  readEndpoint: z.literal('movimentoitem?_method=PATCH'),
  readBody: z.string(),
  readExpiresAt: z.string(),
}).strict();

export const AeroDispatchReleaseSchema = z.object({
  launchIds: z.array(PositiveIdSchema).min(1).max(64),
  attemptId: AeroAttemptIdSchema,
}).strict();

export const AeroDispatchReleasedSchema = z.object({
  released: z.array(z.number().int()),
}).strict();
