import { z } from 'zod';
import { MAX_SALIDA_ITEMS, SALIDA_BLOCKS } from './salida.catalog.js';

/**
 * The shapes the salida endpoints answer with and accept, which is what the published contract describes.
 *
 * Kept next to the module rather than in the document, because a document that describes a shape nobody
 * declared is a document that drifts. Every response is `.strict()` for the reason `contracts/common.schema.ts`
 * explains: a plain object would strip an extra field silently, and the contract test would then prove nothing.
 */

/** The codes this module answers with, so the screen can branch on the reason instead of the sentence. */
export const SALIDA_ERROR_CODES = {
  INVALID_ITEMS: 'SALIDA_INVALID_ITEMS',
  UNKNOWN_PRODUCT: 'SALIDA_UNKNOWN_PRODUCT',
  INVALID_DATE_FORMAT: 'SALIDA_INVALID_DATE_FORMAT',
  INVALID_ID: 'SALIDA_INVALID_ID',
  NOT_FOUND: 'SALIDA_NOT_FOUND',
  NOT_OWNER: 'SALIDA_NOT_OWNER',
  PHOTO_LIMIT: 'SALIDA_PHOTO_LIMIT',
  INVALID_PHOTO: 'SALIDA_INVALID_PHOTO',
  PHOTO_TOO_LARGE: 'SALIDA_PHOTO_TOO_LARGE',
  INVALID_ERP_RESULT: 'SALIDA_INVALID_ERP_RESULT',
  ERP_CONFIRMED: 'SALIDA_ERP_CONFIRMED',
  DISPATCH_IN_FLIGHT: 'SALIDA_DISPATCH_IN_FLIGHT',
  ERP_UNCERTAIN: 'SALIDA_ERP_UNCERTAIN',
  ERP_RESULT_ATTEMPT_MISMATCH: 'SALIDA_ERP_RESULT_ATTEMPT_MISMATCH',
  DELETE_FAILED: 'SALIDA_DELETE_FAILED',
  HISTORY_FROZEN: 'SALIDA_HISTORY_FROZEN',
  OUTSIDE_TODAY: 'SALIDA_OUTSIDE_TODAY',
} as const;

export type SalidaErrorCode = (typeof SALIDA_ERROR_CODES)[keyof typeof SALIDA_ERROR_CODES];

export const SalidaBlockSchema = z.enum(SALIDA_BLOCKS);

/** One row of the fixed catalogue, in the order the launch screen renders it. */
export const SalidaProductSchema = z
  .object({
    code: z.string(),
    name: z.string(),
    block: SalidaBlockSchema,
  })
  .strict();

export const SalidaCatalogResponseSchema = z.object({ products: z.array(SalidaProductSchema) }).strict();

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

const quantities = z.object({
  code: z.string().regex(/^\d{4}$/, 'code must be four digits'),
  quantity: z.number().int().positive(),
}).strict();

/**
 * The body of `POST /api/salida`: what the operator filled in, and nothing else.
 *
 * The date and the operator are not fields. The date is the plant's today and the operator is the session,
 * so a client cannot backdate a baixa or attribute one to somebody else. Whether a code exists in the
 * catalogue is a rule of this module and not of the shape, so it is answered by the route with its own code;
 * a duplicated code is refused here because two lines of the same product are always a typo, never an intent.
 */
export const CreateSalidaBodySchema = z
  .object({
    items: z.array(quantities).min(1).max(MAX_SALIDA_ITEMS),
  })
  .strict()
  .refine((body) => new Set(body.items.map((item) => item.code)).size === body.items.length, {
    message: 'the same product code cannot appear twice',
    path: ['items'],
  });

/** One item of a stored movement: the catalogue as it was when the operator launched it. */
export const SalidaItemSchema = z
  .object({
    id: z.number().int(),
    product_code: z.string(),
    product_name: z.string(),
    block: SalidaBlockSchema,
    quantity: z.number().int(),
    position: z.number().int(),
  })
  .strict();

/**
 * One photo of a movement.
 *
 * `url` is the authenticated route and `publicUrl` the tokenised one the share sheet hands to somebody
 * without a session; both are projected by the read, never stored.
 */
export const SalidaPhotoSchema = z
  .object({
    id: z.number().int(),
    file_path: z.string(),
    file_size: z.number().int(),
    mime_type: z.string(),
    url: z.string(),
    publicUrl: z.string(),
    created_at: z.string(),
  })
  .strict();

/** The three answers the reconciliation can give, which is the vocabulary the history card renders. */
export const SalidaReconciliationSchema = z
  .object({
    status: z.enum(['reconciled', 'partial', 'pending']),
    ent_lans: z.array(z.number().int()),
    matched_item_ids: z.array(z.number().int()),
  })
  .strict();

export const SalidaLockSchema = z
  .object({
    reason: z.enum([
      'claim-active',
      'erp-sent',
      'erp-partial',
      'erp-uncertain',
      'erp-confirmed',
      'reconciled',
      'reconciled-partial',
    ]),
    absolute: z.boolean(),
  })
  .strict();

export const SalidaErpStatusSchema = z.enum(['sent', 'partial', 'failed']);

/** The ERP transmission state of one movement, separate from seat reconciliation. */
export const SalidaErpSchema = z
  .object({
    status: SalidaErpStatusSchema,
    message: z.string().nullable(),
    sentAt: z.string(),
  })
  .strict();

export const SalidaMovementSchema = z
  .object({
    id: z.number().int(),
    movement_date: z.string(),
    user_id: z.number().int().nullable(),
    username: z.string(),
    display_name: z.string(),
    created_at: z.string(),
    items: z.array(SalidaItemSchema),
    photos: z.array(SalidaPhotoSchema),
    total_units: z.number().int(),
    reconciliation: SalidaReconciliationSchema,
    erp: SalidaErpSchema.nullable(),
    /** Items cuyo último viaje pudo grabar en el ERP sin desenlace cierto: verificar antes de reenviar. */
    erp_uncertain_item_ids: z.array(z.number().int()),
    /** Items que no se pueden reenviar todavía (inciertos, confirmados sin espejo o reconciliados). */
    erp_blocked_item_ids: z.array(z.number().int()),
    /** Items cuya ausencia en el ERP ya probó una lectura completa: se pueden enviar. */
    erp_verified_absent_item_ids: z.array(z.number().int()),
    /** Clasificación del bloqueo ERP; `absolute` no admite desbloqueo administrativo. */
    lock: SalidaLockSchema.nullable().optional(),
  })
  .strict();

export const SalidaCreateResponseSchema = z.object({ movement: SalidaMovementSchema }).strict();

const SalidaAttemptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/**
 * Body of `POST /api/salida/:id/erp-result`: what the ERP sync reported, atado al plan.
 *
 * Strict schema: no extra fields allowed; message max 512 characters. `attemptId` es
 * obligatorio y debe ser el attempt vigente del claim de este movimiento (titular o
 * Administrador): sin plan del servidor no hay veredicto que registrar, así un autenticado
 * no puede fabricar un `sent` sin haber reclamado el viaje.
 */
export const SalidaErpResultBodySchema = z
  .object({
    status: SalidaErpStatusSchema,
    message: z.string().max(512).nullable().optional(),
    attemptId: SalidaAttemptIdSchema,
    /**
     * Desenlace por item del viaje (anti-duplicado): qué items confirmó el
     * ERP, cuáles rechazó con certeza y cuáles quedaron inciertos por
     * timeout/sin respuesta. Sin estos campos el servidor no puede saber qué
     * item de un parcial es seguro reenviar y todos quedan inciertos hasta
     * verificar el espejo. Deben ser disjuntos y pertenecer al claim vigente.
     */
    sentItemIds: z.array(z.number().int().positive()).max(64).optional(),
    failedItemIds: z.array(z.number().int().positive()).max(64).optional(),
    uncertainItemIds: z.array(z.number().int().positive()).max(64).optional(),
  })
  .strict()
  .refine(
    (body) => {
      const all = [
        ...(body.sentItemIds ?? []),
        ...(body.failedItemIds ?? []),
        ...(body.uncertainItemIds ?? []),
      ];
      return new Set(all).size === all.length;
    },
    { message: 'sentItemIds, failedItemIds and uncertainItemIds must be disjoint' },
  );

export const SalidaErpResultResponseSchema = z.object({ movement: SalidaMovementSchema }).strict();

export const SalidaListResponseSchema = z
  .object({
    date: dateOnly,
    movements: z.array(SalidaMovementSchema),
  })
  .strict();

/** Intención del claim Android Salida: items exactos del viaje y attempt anterior si renueva. */
export const SalidaDispatchClaimBodySchema = z.object({
  itemIds: z.array(z.number().int().positive()).min(1).max(8),
  previousAttemptId: SalidaAttemptIdSchema.optional(),
}).strict();

/** Claim concedido con payloads construidos por el servidor y read-attempt de auto-lectura. */
export const SalidaDispatchClaimSchema = z.object({
  movement_id: z.number().int(),
  attemptId: SalidaAttemptIdSchema,
  claimed_at: z.string(),
  expires_at: z.string(),
  renewed: z.boolean(),
  claimedItemIds: z.array(z.number().int()),
  itemIds: z.array(z.number().int()).min(1).max(8),
  endpoint: z.literal('saidasitem'),
  payloadBodies: z.array(z.string()).min(1).max(8),
  date: z.string(),
  readAttemptId: SalidaAttemptIdSchema,
  readEndpoint: z.literal('movimentoitem?_method=PATCH'),
  readBody: z.string(),
  readExpiresAt: z.string(),
}).strict();

export const SalidaDispatchReleaseBodySchema = z.object({
  attemptId: SalidaAttemptIdSchema,
}).strict();

/** La respuesta de soltar el reclamo, para que el cliente sepa que su viaje no quedó prendido. */
export const SalidaDispatchReleaseSchema = z.object({
  movement_id: z.number().int(),
  released: z.boolean(),
}).strict();

/** One day of the history: what it moved, and the movements themselves in launch order. */
export const SalidaHistoryDaySchema = z
  .object({
    date: z.string(),
    total_units: z.number().int(),
    movements: z.array(SalidaMovementSchema),
  })
  .strict();

export const SalidaHistoryResponseSchema = z.object({ days: z.array(SalidaHistoryDaySchema) }).strict();

export const SalidaPhotoResponseSchema = z.object({ photo: SalidaPhotoSchema }).strict();

export const SalidaPhotosResponseSchema = z.object({ photos: z.array(SalidaPhotoSchema) }).strict();

export type SalidaProductResponse = z.infer<typeof SalidaProductSchema>;
export type SalidaItemInput = z.infer<typeof quantities>;
export type CreateSalidaBody = z.infer<typeof CreateSalidaBodySchema>;
export type SalidaItem = z.infer<typeof SalidaItemSchema>;
export type SalidaPhoto = z.infer<typeof SalidaPhotoSchema>;
export type SalidaReconciliation = z.infer<typeof SalidaReconciliationSchema>;
export type SalidaErpStatus = z.infer<typeof SalidaErpStatusSchema>;
export type SalidaErp = z.infer<typeof SalidaErpSchema>;
export type SalidaErpResultBody = z.infer<typeof SalidaErpResultBodySchema>;
export type SalidaMovement = z.infer<typeof SalidaMovementSchema>;
export type SalidaHistoryDay = z.infer<typeof SalidaHistoryDaySchema>;
