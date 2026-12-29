import { z } from 'zod';

/**
 * Notifications module schemas (buzón de avisos por usuario, MVP Vía 1).
 *
 * The payload is the machine-readable summary the Android centre renders
 * without parsing the pt-BR body: which trip, which day, which product and,
 * when a mirror read resolved the trip, which ERP seat (`entLan`) closed it.
 */
export const NotificationPayloadSchema = z
  .object({
    side: z.enum(['E', 'S']).nullable().optional(),
    attemptId: z.string().nullable().optional(),
    movementDate: z.string().nullable().optional(),
    productName: z.string().nullable().optional(),
    productCode: z.string().nullable().optional(),
    quantity: z.number().nullable().optional(),
    unitCount: z.number().int().nullable().optional(),
    entLan: z.number().int().nullable().optional(),
    launchId: z.number().int().nullable().optional(),
    movementId: z.number().int().nullable().optional(),
    counts: z
      .object({
        launched: z.number().int(),
        confirmed: z.number().int(),
        pending: z.number().int(),
        errors: z.number().int(),
      })
      .nullable()
      .optional(),
  })
  .strict();

export type NotificationPayload = z.infer<typeof NotificationPayloadSchema>;

export const NotificationItemSchema = z
  .object({
    id: z.number().int(),
    type: z.string(),
    severity: z.enum(['alert', 'silent', 'center']),
    title: z.string(),
    body: z.string(),
    createdAt: z.string(),
    readAt: z.string().nullable(),
    payload: NotificationPayloadSchema,
  })
  .strict();

export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const NotificationListResponseSchema = z
  .object({
    items: z.array(NotificationItemSchema),
    unreadCount: z.number().int(),
  })
  .strict();

export type NotificationListResponse = z.infer<typeof NotificationListResponseSchema>;

export const NotificationReadResponseSchema = z
  .object({
    item: NotificationItemSchema,
    unreadCount: z.number().int(),
  })
  .strict();

export const NotificationReadAllResponseSchema = z
  .object({
    updated: z.number().int(),
    unreadCount: z.number().int(),
  })
  .strict();

/**
 * Two reading directions over the same mailbox:
 * - `afterId` is the polling cursor (WorkManager): only newer rows, ascending.
 * - `beforeId` + `limit` pages the in-app centre: newest first, descending.
 */
export const NotificationListQuerySchema = z.object({
  afterId: z.coerce.number().int().nonnegative().optional(),
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type NotificationListQuery = z.infer<typeof NotificationListQuerySchema>;
