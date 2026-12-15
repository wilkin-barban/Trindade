import { z } from 'zod';
import {
  AeroBridgeEnvelopeSchema,
  AeroBridgeStepSchema,
  AeroBridgeTicketBodySchema,
} from './aero.vault.schema.js';

/** Contrato publicado del cofre ERP y de los tickets de puente. */

export const AeroVaultSettingsResponseSchema = z.object({
  configured: z.boolean(),
  wsUrl: z.string().nullable(),
  username: z.string().nullable(),
  hasPassword: z.boolean(),
  vaultVersion: z.number().int().positive().nullable(),
  updatedAt: z.string().nullable(),
}).strict();

export const AeroVaultSettingsRequestSchema = z.object({
  wsUrl: z.string().min(1).max(2048),
  username: z.string().min(1).max(64),
  password: z.string().max(256).optional(),
}).strict();

export const AeroBridgeActionSchema = z.enum(['entrada', 'entrada_lote', 'saida', 'movimentos', 'test']);

/** Intención discriminada sin payloads del cliente; el servidor construye el ERP. */
export const AeroBridgeTicketRequestSchema = AeroBridgeTicketBodySchema;

export const AeroBridgeTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  ticketUrl: z.string().min(1),
  expiresAt: z.string().min(1),
  attemptId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
}).strict();

export { AeroBridgeEnvelopeSchema, AeroBridgeStepSchema };

export type AeroVaultSettingsResponse = z.infer<typeof AeroVaultSettingsResponseSchema>;
export type AeroVaultSettingsRequest = z.infer<typeof AeroVaultSettingsRequestSchema>;
export type AeroBridgeActionContract = z.infer<typeof AeroBridgeActionSchema>;
export type AeroBridgeTicketRequest = z.infer<typeof AeroBridgeTicketRequestSchema>;
export type AeroBridgeTicketResponse = z.infer<typeof AeroBridgeTicketResponseSchema>;
export type AeroBridgeEnvelopeContract = z.infer<typeof AeroBridgeEnvelopeSchema>;
