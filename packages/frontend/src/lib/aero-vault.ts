import { api } from '../api/client.js';

/**
 * Client of the ERP vault and of the bridge tickets (Fase 2).
 *
 * The page declares intent only: launch groups, a Salida movement with item ids, a movements
 * date with sides, or a bare test. It never sends ERP payloads as authority -- the server builds
 * the certified bodies from local rows, claims them under its own attemptId and only then mints
 * the ticket. The answer is validated here, before any caller can navigate to Scriptable: a
 * ticket that is not 43 base64url chars, a ticketUrl that is not the pinned production redeem
 * URL (or the explicitly configured dev origin in a non-production build) or a missing
 * attemptId is an actionable refusal, and Scriptable is never opened with it.
 */

export interface AeroVaultSettings {
  configured: boolean;
  wsUrl: string | null;
  username: string | null;
  hasPassword: boolean;
  vaultVersion: number | null;
  updatedAt: string | null;
}

export type AeroBridgeAction = 'entrada' | 'entrada_lote' | 'saida' | 'movimentos' | 'test';
export type AeroMovementSide = 'E' | 'S';

/** Discriminated intent of POST /bridge-tickets. There is no payloads field, by design. */
export type AeroBridgeTicketIntent =
  | {
      action: 'entrada';
      launchGroups: readonly (readonly number[])[];
      previousAttemptId?: string;
      callbackPath?: string;
    }
  | {
      action: 'entrada_lote';
      launchGroups: readonly (readonly number[])[];
      previousAttemptId?: string;
      callbackPath?: string;
    }
  | {
      action: 'saida';
      movementId: number;
      itemIds: readonly number[];
      previousAttemptId?: string;
      callbackPath?: string;
    }
  | { action: 'movimentos'; date: string; sides: readonly AeroMovementSide[]; callbackPath?: string }
  | {
      action: 'test';
      callbackPath?: string;
      testCredential?: { username: string; password: string; current_password: string };
      targetUserId?: number;
      current_password?: string;
    };

export interface AeroBridgeTicket {
  ticket: string;
  ticketUrl: string;
  expiresAt: string;
  attemptId: string;
}

export interface AeroVaultClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  del<T = void>(path: string, init?: RequestInit): Promise<T>;
}

export const AERO_VAULT_SETTINGS_PATH = '/integration/aero/settings';
export const AERO_VAULT_TICKETS_PATH = '/integration/aero/bridge-tickets';
export const AERO_PRODUCTION_ORIGIN = 'https://trindademasas.duckdns.org';
export const AERO_BRIDGE_REDEEM_PATH = '/api/integration/aero/bridge-tickets/redeem';
export const AERO_PRODUCTION_TICKET_URL = `${AERO_PRODUCTION_ORIGIN}${AERO_BRIDGE_REDEEM_PATH}`;
export const AERO_PLANT_WS_URL = 'http://192.168.25.250:1453/api';
export const AERO_BRIDGE_VERSION = '2.3.0';

const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ATTEMPT_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** A ticket answer this page must not hand to Scriptable. The ERP was never called. */
export class AeroBridgeTicketValidationError extends Error {
  readonly code: 'bridge_untrusted_ticket_url' | 'bridge_ticket_invalid';
  readonly attemptId: string | null;
  constructor(code: 'bridge_untrusted_ticket_url' | 'bridge_ticket_invalid', attemptId: string | null = null) {
    super(code);
    this.name = 'AeroBridgeTicketValidationError';
    this.code = code;
    this.attemptId = attemptId;
  }
}

function toAeroVaultSettings(raw: AeroVaultSettings | null | undefined): AeroVaultSettings {
  return {
    configured: raw?.configured === true,
    wsUrl: typeof raw?.wsUrl === 'string' ? raw.wsUrl : null,
    username: typeof raw?.username === 'string' ? raw.username : null,
    hasPassword: raw?.hasPassword === true,
    vaultVersion:
      typeof raw?.vaultVersion === 'number' && Number.isInteger(raw.vaultVersion) && raw.vaultVersion > 0
        ? raw.vaultVersion
        : null,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function settingsBody(input: {
  wsUrl: string;
  username: string;
  password?: string;
  /** Reauth de la cuenta Trindade (Fase 3): exigida para cambiar la credencial. */
  currentPassword?: string;
}): { wsUrl: string; username: string; password?: string; current_password?: string } {
  const body: { wsUrl: string; username: string; password?: string; current_password?: string } = {
    wsUrl: input.wsUrl,
    username: input.username,
  };
  if (typeof input.password === 'string' && input.password.trim() !== '') {
    body.password = input.password;
  }
  // Nunca se precarga ni se guarda: viaja una vez en este PUT y el panel lo
  // limpia. Vacío se omite para que el servidor responda su rechazo veraz en
  // vez de recibir una cadena que no es una contraseña.
  if (typeof input.currentPassword === 'string' && input.currentPassword !== '') {
    body.current_password = input.currentPassword;
  }
  return body;
}

export async function fetchAeroVaultSettings(
  client: AeroVaultClient = api,
): Promise<AeroVaultSettings> {
  const raw = await client.get<AeroVaultSettings>(AERO_VAULT_SETTINGS_PATH);
  return toAeroVaultSettings(raw);
}

export async function saveAeroVaultSettings(
  input: { wsUrl: string; username: string; password?: string; currentPassword?: string },
  client: AeroVaultClient = api,
): Promise<AeroVaultSettings> {
  const raw = await client.put<AeroVaultSettings>(AERO_VAULT_SETTINGS_PATH, settingsBody(input));
  return toAeroVaultSettings(raw);
}

/**
 * Borra el cofre. Fase 3: también es un cambio de credencial, así que viaja la
 * reauth (`current_password`) en el cuerpo, igual que en el PUT; sin ella el
 * servidor responde 401 y el botón «Borrar» nunca vaciaba el cofre.
 */
export async function deleteAeroVaultSettings(
  currentPassword: string,
  client: AeroVaultClient = api,
): Promise<void> {
  await client.del(AERO_VAULT_SETTINGS_PATH, {
    body: JSON.stringify({ current_password: currentPassword }),
  });
}

export async function fetchAdminAeroVaultSettings(
  userId: number,
  client: AeroVaultClient = api,
): Promise<AeroVaultSettings> {
  const raw = await client.get<AeroVaultSettings>(`${AERO_VAULT_SETTINGS_PATH}/users/${userId}`);
  return toAeroVaultSettings(raw);
}

export async function saveAdminAeroVaultSettings(
  userId: number,
  input: { username: string; password?: string; currentPassword: string },
  client: AeroVaultClient = api,
): Promise<AeroVaultSettings> {
  const body: { username: string; password?: string; current_password: string } = {
    username: input.username,
    current_password: input.currentPassword,
  };
  if (typeof input.password === 'string' && input.password.trim() !== '') body.password = input.password;
  const raw = await client.put<AeroVaultSettings>(`${AERO_VAULT_SETTINGS_PATH}/users/${userId}`, body);
  return toAeroVaultSettings(raw);
}

export async function deleteAdminAeroVaultSettings(
  userId: number,
  currentPassword: string,
  client: AeroVaultClient = api,
): Promise<void> {
  await client.del(`${AERO_VAULT_SETTINGS_PATH}/users/${userId}`, {
    body: JSON.stringify({ current_password: currentPassword }),
  });
}

export interface AeroTicketValidationOptions {
  /** Production builds pin the production origin and ignore any dev origin. */
  production?: boolean;
  /** Explicit dev origin (VITE_AERO_PUBLIC_ORIGIN), honoured only outside production. */
  devOrigin?: string | null;
}

function buildTicketValidationOptions(): AeroTicketValidationOptions {
  const env = (import.meta as { env?: Record<string, unknown> }).env ?? {};
  return {
    production: env.PROD === true,
    devOrigin: typeof env.VITE_AERO_PUBLIC_ORIGIN === 'string' ? env.VITE_AERO_PUBLIC_ORIGIN : null,
  };
}

function exactOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    if (parsed.pathname.replace(/\/+$/, '') !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Validates the minted ticket before navigation.
 *
 * Production is exact. A dev origin is accepted only when the build is not production and the
 * origin was configured explicitly (VITE_AERO_PUBLIC_ORIGIN, matching the backend
 * PUBLIC_APP_URL); the page origin alone never widens the pin.
 */
export function validateAeroBridgeTicket(
  raw: unknown,
  options: AeroTicketValidationOptions = buildTicketValidationOptions(),
): AeroBridgeTicket {
  const record = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const attemptId = typeof record.attemptId === 'string' && ATTEMPT_PATTERN.test(record.attemptId)
    ? record.attemptId
    : null;
  const ticket = typeof record.ticket === 'string' ? record.ticket : '';
  const ticketUrl = typeof record.ticketUrl === 'string' ? record.ticketUrl : '';
  const expiresAt = typeof record.expiresAt === 'string' ? record.expiresAt : '';

  const allowed = new Set<string>([AERO_PRODUCTION_TICKET_URL]);
  if (!options.production) {
    const dev = exactOrigin(options.devOrigin);
    if (dev) allowed.add(`${dev}${AERO_BRIDGE_REDEEM_PATH}`);
  }
  if (!allowed.has(ticketUrl)) {
    throw new AeroBridgeTicketValidationError('bridge_untrusted_ticket_url', attemptId);
  }
  if (!TICKET_PATTERN.test(ticket) || !attemptId || !expiresAt || Number.isNaN(Date.parse(expiresAt))) {
    throw new AeroBridgeTicketValidationError('bridge_ticket_invalid', attemptId);
  }
  return { ticket, ticketUrl, expiresAt, attemptId };
}

function ticketBody(intent: AeroBridgeTicketIntent): Record<string, unknown> {
  // Rebuilt key by key: a caller smuggling payloads/headers/password loses them here, and the
  // strict backend schema would refuse them anyway.
  const body: Record<string, unknown> = { action: intent.action };
  if (intent.action === 'entrada' || intent.action === 'entrada_lote') {
    body.launchGroups = intent.launchGroups.map((group) => [...group]);
    if (intent.previousAttemptId) body.previousAttemptId = intent.previousAttemptId;
  } else if (intent.action === 'saida') {
    body.movementId = intent.movementId;
    body.itemIds = [...intent.itemIds];
    if (intent.previousAttemptId) body.previousAttemptId = intent.previousAttemptId;
  } else if (intent.action === 'movimentos') {
    body.date = intent.date;
    body.sides = [...intent.sides];
  }
  if (intent.action === 'test' && intent.testCredential) {
    body.testCredential = { ...intent.testCredential };
  }
  if (intent.action === 'test' && intent.targetUserId !== undefined) {
    body.targetUserId = intent.targetUserId;
    if (intent.current_password) body.current_password = intent.current_password;
  }
  if (intent.callbackPath !== undefined) body.callbackPath = intent.callbackPath;
  return body;
}

/** Asks the server for a one-time ticket for one declared intent, and validates the answer. */
export async function requestAeroBridgeTicket(
  intent: AeroBridgeTicketIntent,
  client: AeroVaultClient = api,
  validation: AeroTicketValidationOptions = buildTicketValidationOptions(),
): Promise<AeroBridgeTicket> {
  const raw = await client.post<unknown>(AERO_VAULT_TICKETS_PATH, ticketBody(intent));
  return validateAeroBridgeTicket(raw, validation);
}

/**
 * Releases a Masas claim whose trip provably never called the ERP (untrusted ticket answer or
 * a Scriptable envelope rejection). Best effort: a failed release only means the claim expires
 * on its own; it never turns the refusal into a write.
 */
export async function releaseAeroMassasClaim(
  launchIds: readonly number[],
  attemptId: string | null | undefined,
  client: AeroVaultClient = api,
): Promise<void> {
  if (!attemptId || launchIds.length === 0) return;
  try {
    await client.post('/integration/aero/dispatch-claims/release', {
      launchIds: [...launchIds],
      attemptId,
    });
  } catch {
    /* the claim TTL is the fallback */
  }
}

/** Salida twin of releaseAeroMassasClaim, for trips that never called the ERP. */
export async function releaseAeroSalidaClaim(
  movementId: number,
  attemptId: string | null | undefined,
  client: AeroVaultClient = api,
): Promise<void> {
  if (!attemptId) return;
  try {
    await client.post(`/salida/${movementId}/dispatch-release`, { attemptId });
  } catch {
    /* the claim TTL is the fallback */
  }
}
