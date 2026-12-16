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
  // Fase 3: cambiar la credencial ERP exige Administrador reautenticado con su
  // contraseña de cuenta actual. Nunca se devuelve ni se guarda.
  current_password: z.string().min(1).max(256),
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

export const AeroAdminVaultSettingsRequestSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().max(256).optional(),
  current_password: z.string().min(1).max(256),
}).strict();
export type AeroAdminVaultSettingsRequest = z.infer<typeof AeroAdminVaultSettingsRequestSchema>;

/** Solo para Android del propio trabajador: entrega su credencial por HTTPS autenticado. */
export const AeroVaultCredentialSyncResponseSchema = z.object({
  configured: z.boolean(),
  wsUrl: z.string().nullable(),
  username: z.string().nullable(),
  password: z.string().nullable(),
  vaultVersion: z.number().int().positive().nullable(),
  updatedAt: z.string().nullable(),
}).strict();
export type AeroVaultCredentialSyncResponse = z.infer<typeof AeroVaultCredentialSyncResponseSchema>;

export const AeroVaultSettingsDeleteRequestSchema = z.object({
  current_password: z.string().min(1).max(256),
}).strict();
export type AeroVaultSettingsDeleteRequest = z.infer<typeof AeroVaultSettingsDeleteRequestSchema>;
