import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { decryptSecret, encryptSecret, type VaultSecret } from './vault.crypto.js';
import { aeroVaultSettingsRow, type AeroVaultSettingsRow } from './aero.settings.service.js';
import type { AeroBridgeActionName, AeroBridgeEnvelopeContract, AeroBridgeStep } from './aero.vault.schema.js';
import {
  PLANT_WS_URL,
  isPinnedBridgeCallbackUrl,
  normalizePinnedWsUrl,
  resolvePinnedBridgeCallbackUrl,
  resolvePinnedPublicOrigin,
} from './aero.bridge-security.js';
import { buildAutoReadBody, type AeroMovementSide } from './aero.payloads.service.js';
import { ingestBridgeTicketMovements } from './aero.movements.service.js';
import {
  applyTicketResultToDispatchUnits,
  markDispatchUnitsRedeemed,
} from './aero.dispatch-units.service.js';

/**
 * Tickets de puente de un solo uso.
 *
 * El attempt_id lo genera el servidor al acuñar, viaja en respuesta/sobre/callback y ata
 * claim, resultado y snapshot. El resultado sólo se acepta tras el canje y durante
 * 15 minutos; la primera escritura manda para todas las acciones.
 */
export const BRIDGE_TICKET_TTL_MS = 120_000;
export const BRIDGE_TICKET_RESULT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_PENDING_BRIDGE_TICKETS = 8;
export const BRIDGE_TICKET_HEADER = 'x-trindade-ticket';
export const DEFAULT_BRIDGE_CALLBACK_PATH = '/massas-launch';
const REDEEM_PATH = '/api/integration/aero/bridge-tickets/redeem';
const RESULT_PATH = '/api/integration/aero/bridge-tickets/result';
const TABLE = 'aero_bridge_tickets';

/** Credencial de prueba escrita y aún no guardada: cifrada, solo en memoria, muere con el ticket. */
const ephemeralTestCredentials = new Map<string, { username: string; secret: VaultSecret; expiresAt: number }>();

export const BRIDGE_ENDPOINT_BY_ACTION: Record<AeroBridgeActionName, string> = {
  entrada: 'entradasitem',
  entrada_lote: 'entradasitem',
  saida: 'saidasitem',
  movimentos: 'movimentoitem?_method=PATCH',
  test: 'usuarios',
};

export interface AeroBridgeTicketRow {
  id: number;
  token_hash: string;
  user_id: number;
  action: AeroBridgeActionName;
  endpoint: string;
  body: string;
  bodies: string | null;
  callback_url: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
  result: string | null;
  result_at: string | null;
  attempt_id: string | null;
  vault_version: number | null;
  movement_date: string | null;
  movement_sides: string | null;
  launch_groups: string | null;
  movement_id: number | null;
  item_ids: string | null;
}

export interface IssuedBridgeTicket {
  ticket: string;
  ticketUrl: string;
  expiresAt: string;
  attemptId: string;
}

export type RedeemBridgeTicketResult =
  | { ok: true; envelope: AeroBridgeEnvelopeContract }
  | { ok: false; code: 'AERO_TICKET_NOT_FOUND' | 'AERO_TICKET_UNUSABLE' | 'AERO_BRIDGE_INVALID_DESTINATION' };

export function newAeroAttemptId(): string {
  return randomUUID();
}

/** Origen fijado; null en producción si la configuración intenta moverlo. */
export function resolvePublicAppUrl(environment: Record<string, string | undefined> = process.env): string | null {
  return resolvePinnedPublicOrigin(environment);
}

export function bridgeTicketRedeemUrl(publicAppUrl: string): string {
  return `${publicAppUrl.replace(/\/+$/, '')}${REDEEM_PATH}`;
}

export function resolveBridgeCallbackUrl(
  action: AeroBridgeActionName,
  callbackPath: string | null,
  publicAppUrl: string,
  attemptId: string,
): string | null {
  return resolvePinnedBridgeCallbackUrl(action, callbackPath, publicAppUrl, attemptId);
}

export function hashBridgeTicket(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Limpieza: no canjeados vencidos, canjeados sin resultado tras 15m y resultados viejos. */
export function purgeExpiredBridgeTickets(db: Database.Database, now: Date = new Date()): number {
  const nowIso = now.toISOString();
  const resultCutoff = new Date(now.getTime() - BRIDGE_TICKET_RESULT_WINDOW_MS).toISOString();
  return db.prepare(
    `DELETE FROM ${TABLE}
      WHERE (used_at IS NULL AND expires_at <= ?)
         OR (used_at IS NOT NULL AND result IS NULL AND used_at <= ?)
         OR (result IS NOT NULL AND result_at IS NOT NULL AND result_at <= ?)`,
  ).run(nowIso, resultCutoff, resultCutoff).changes;
}

function dropOldestPendingTickets(db: Database.Database, userId: number, count: number): void {
  if (count <= 0) return;
  db.prepare(
    `DELETE FROM ${TABLE} WHERE id IN (
       SELECT id FROM ${TABLE} WHERE user_id = ? AND used_at IS NULL ORDER BY created_at ASC, id ASC LIMIT ?
     )`,
  ).run(userId, count);
}

function makeRoomForTicket(db: Database.Database, userId: number, now: Date): void {
  purgeExpiredBridgeTickets(db, now);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE user_id = ? AND used_at IS NULL`).get(userId) as { n: number };
  dropOldestPendingTickets(db, userId, row.n + 1 - MAX_PENDING_BRIDGE_TICKETS);
}

export interface IssueBridgeTicketInput {
  userId: number;
  action: AeroBridgeActionName;
  payloadBodies: string[];
  callbackUrl: string;
  publicAppUrl: string;
  attemptId: string;
  vaultVersion: number;
  movementDate: string | null;
  movementSides: AeroMovementSide[];
  launchGroups?: number[][];
  movementId?: number | null;
  itemIds?: number[];
  testCredential?: { username: string; password: string };
  vaultKey?: Buffer;
}

export function issueBridgeTicket(
  db: Database.Database,
  input: IssueBridgeTicketInput,
  now: Date = new Date(),
): IssuedBridgeTicket {
  const token = randomBytes(32).toString('base64url');
  const body = input.payloadBodies[0];
  const carriesEveryBody =
    input.action === 'entrada_lote' ||
    (input.action === 'saida' && input.payloadBodies.length > 1) ||
    (input.action === 'movimentos' && input.payloadBodies.length > 1);
  const bodies = carriesEveryBody ? JSON.stringify(input.payloadBodies) : null;
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + BRIDGE_TICKET_TTL_MS).toISOString();

  db.transaction(() => {
    makeRoomForTicket(db, input.userId, now);
    db.prepare(
      `INSERT INTO ${TABLE}
        (token_hash, user_id, action, endpoint, body, bodies, callback_url, expires_at, used_at, created_at,
         attempt_id, vault_version, movement_date, movement_sides, launch_groups, movement_id, item_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      hashBridgeTicket(token),
      input.userId,
      input.action,
      BRIDGE_ENDPOINT_BY_ACTION[input.action],
      body,
      bodies,
      input.callbackUrl,
      expiresAt,
      createdAt,
      input.attemptId,
      input.vaultVersion,
      input.movementDate,
      input.movementSides.length > 0 ? JSON.stringify(input.movementSides) : null,
      input.launchGroups ? JSON.stringify(input.launchGroups) : null,
      input.movementId ?? null,
      input.itemIds ? JSON.stringify(input.itemIds) : null,
    );
  })();

  if (input.action === 'test' && input.testCredential && input.vaultKey) {
    ephemeralTestCredentials.set(input.attemptId, {
      username: input.testCredential.username,
      secret: encryptSecret(input.testCredential.password, input.vaultKey),
      expiresAt: now.getTime() + BRIDGE_TICKET_TTL_MS,
    });
  }
  return { ticket: token, ticketUrl: bridgeTicketRedeemUrl(input.publicAppUrl), expiresAt, attemptId: input.attemptId };
}

function buildBridgeEnvelope(
  ticket: AeroBridgeTicketRow,
  settings: AeroVaultSettingsRow,
  password: string,
  publicOrigin: string,
): AeroBridgeEnvelopeContract {
  const base = normalizePinnedWsUrl(settings.ws_url)!;
  const headers = {
    Authorization: `Basic ${Buffer.from(`${settings.erp_username}:${password}`, 'utf8').toString('base64')}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const envelope: AeroBridgeEnvelopeContract = {
    attemptId: ticket.attempt_id,
    url: `${base}/${ticket.endpoint}`,
    method: 'POST',
    headers,
    body: ticket.body,
    callback: ticket.callback_url,
    resultUrl: `${publicOrigin}${RESULT_PATH}`,
  };
  if (ticket.bodies !== null) envelope.bodies = JSON.parse(ticket.bodies) as string[];

  if (ticket.action === 'entrada' || ticket.action === 'entrada_lote' || ticket.action === 'saida') {
    const step1: AeroBridgeStep = {
      url: `${base}/${ticket.endpoint}`,
      method: 'POST',
      headers,
      body: ticket.body,
      ...(envelope.bodies !== undefined ? { bodies: envelope.bodies } : {}),
    };
    const step2: AeroBridgeStep = {
      url: `${base}/movimentoitem?_method=PATCH`,
      method: 'POST',
      headers,
      body: buildAutoReadBody(ticket.movement_date!, ticket.action === 'saida' ? 'S' : 'E'),
    };
    envelope.steps = [step1, step2];
  }
  return envelope;
}

/**
 * Canjea sin quemar el ticket si destino/configuración ya no es el fijado.
 * Todo se valida y descifra dentro de la transacción antes de marcar used_at.
 */
export function redeemBridgeTicket(
  db: Database.Database,
  token: string,
  key: Buffer,
  now: Date = new Date(),
): RedeemBridgeTicketResult {
  const nowIso = now.toISOString();
  return db.transaction((): RedeemBridgeTicketResult => {
    const ticket = db.prepare(`SELECT * FROM ${TABLE} WHERE token_hash = ?`).get(hashBridgeTicket(token)) as
      | AeroBridgeTicketRow
      | undefined;
    if (!ticket) return { ok: false, code: 'AERO_TICKET_NOT_FOUND' };
    if (ticket.used_at !== null || ticket.expires_at <= nowIso) return { ok: false, code: 'AERO_TICKET_UNUSABLE' };

    const publicOrigin = resolvePinnedPublicOrigin();
    if (publicOrigin === null || !isPinnedBridgeCallbackUrl(ticket.action, ticket.callback_url, publicOrigin, ticket.attempt_id)) {
      return { ok: false, code: 'AERO_BRIDGE_INVALID_DESTINATION' };
    }
    const ephemeral = ticket.action === 'test' && ticket.attempt_id
      ? ephemeralTestCredentials.get(ticket.attempt_id)
      : undefined;
    if (ephemeral && ephemeral.expiresAt <= now.getTime()) {
      ephemeralTestCredentials.delete(ticket.attempt_id!);
      return { ok: false, code: 'AERO_TICKET_UNUSABLE' };
    }
    const stored = aeroVaultSettingsRow(db, ticket.user_id);
    const settings: AeroVaultSettingsRow | null = ephemeral
      ? {
          id: 0,
          user_id: ticket.user_id,
          ws_url: PLANT_WS_URL,
          erp_username: ephemeral.username,
          password_ciphertext: ephemeral.secret.ciphertext,
          password_iv: ephemeral.secret.iv,
          password_tag: ephemeral.secret.tag,
          key_version: ephemeral.secret.keyVersion,
          vault_version: ticket.vault_version ?? 1,
          created_at: ticket.created_at,
          updated_at: ticket.created_at,
        }
      : stored;
    if (!settings || normalizePinnedWsUrl(settings.ws_url) === null) {
      return { ok: false, code: 'AERO_BRIDGE_INVALID_DESTINATION' };
    }
    if (!ephemeral && ticket.vault_version !== null && ticket.vault_version !== settings.vault_version) {
      return { ok: false, code: 'AERO_BRIDGE_INVALID_DESTINATION' };
    }
    // Descifrar antes de quemar: una clave mala deja el ticket utilizable tras corregirla.
    const password = decryptSecret(
      {
        ciphertext: settings.password_ciphertext,
        iv: settings.password_iv,
        tag: settings.password_tag,
        keyVersion: settings.key_version,
      },
      key,
    );
    if (ephemeral && ticket.attempt_id) ephemeralTestCredentials.delete(ticket.attempt_id);
    const claimed = db.prepare(`UPDATE ${TABLE} SET used_at = ? WHERE id = ? AND used_at IS NULL`).run(nowIso, ticket.id);
    if (claimed.changes !== 1) return { ok: false, code: 'AERO_TICKET_UNUSABLE' };
    // Desde el canje el desenlace es incierto hasta que el resultado cierto
    // o una lectura posterior lo resuelva: la fila queda bloqueada para
    // reenvío aunque el claim venza y el ticket se purgue.
    markDispatchUnitsRedeemed(db, ticket.attempt_id, now);
    return { ok: true, envelope: buildBridgeEnvelope(ticket, settings, password, publicOrigin) };
  }).immediate();
}

export type StoreBridgeTicketResult =
  | { ok: true; attemptId: string | null; snapshotId: number | null }
  | {
      ok: false;
      code:
        | 'AERO_TICKET_NOT_FOUND'
        | 'AERO_TICKET_RESULT_CONFLICT'
        | 'AERO_TICKET_RESULT_NOT_REDEEMED'
        | 'AERO_TICKET_RESULT_EXPIRED';
    };

/**
 * Guarda el resultado una sola vez, sólo tras canje y dentro de 15 minutos.
 * Si el resultado trae lectura ERP válida, el espejo se ingiere en la misma transacción
 * como snapshot bridge_ticket; una lectura fallida/congelada no invalida la escritura.
 */
export function storeBridgeTicketResult(
  db: Database.Database,
  token: string,
  data: unknown,
  now: Date = new Date(),
): StoreBridgeTicketResult {
  const serialized = JSON.stringify(data);
  return db.transaction((): StoreBridgeTicketResult => {
    purgeExpiredBridgeTickets(db, now);
    const ticket = db.prepare(`SELECT * FROM ${TABLE} WHERE token_hash = ?`).get(hashBridgeTicket(token)) as
      | AeroBridgeTicketRow
      | undefined;
    if (!ticket) return { ok: false, code: 'AERO_TICKET_NOT_FOUND' };
    if (ticket.used_at === null) return { ok: false, code: 'AERO_TICKET_RESULT_NOT_REDEEMED' };
    if (ticket.result !== null) {
      if (ticket.result !== serialized) return { ok: false, code: 'AERO_TICKET_RESULT_CONFLICT' };
      try {
        applyTicketResultToDispatchUnits(db, ticket, JSON.parse(ticket.result) as unknown, now);
      } catch {
        // Resultado ilegible: las unidades quedan inciertas, que es la verdad.
      }
      const existing = ingestBridgeTicketMovements(db, ticket, now);
      return {
        ok: true,
        attemptId: ticket.attempt_id,
        snapshotId: existing && 'snapshotId' in existing ? existing.snapshotId : null,
      };
    }
    const deadline = new Date(ticket.used_at).getTime() + BRIDGE_TICKET_RESULT_WINDOW_MS;
    if (Number.isNaN(deadline) || now.getTime() > deadline) {
      return { ok: false, code: 'AERO_TICKET_RESULT_EXPIRED' };
    }
    db.prepare(`UPDATE ${TABLE} SET result = ?, result_at = ? WHERE id = ? AND result IS NULL`).run(
      serialized,
      now.toISOString(),
      ticket.id,
    );
    const stored = { ...ticket, result: serialized, result_at: now.toISOString() };
    applyTicketResultToDispatchUnits(db, stored, data, now);
    const snapshot = ingestBridgeTicketMovements(db, stored, now);
    return {
      ok: true,
      attemptId: ticket.attempt_id,
      snapshotId: snapshot && 'snapshotId' in snapshot ? snapshot.snapshotId : null,
    };
  }).immediate();
}

/** Lectura exacta por attemptId; nunca cae al último resultado de otro viaje. */
export function readLastBridgeTicketResult(
  db: Database.Database,
  userId: number,
  action: AeroBridgeActionName,
  attemptId: string,
  now: Date = new Date(),
): { ok: true; data: unknown; attemptId: string; action: AeroBridgeActionName } | { ok: false; code: 'AERO_TICKET_RESULT_NOT_FOUND' } {
  purgeExpiredBridgeTickets(db, now);
  const cutoff = new Date(now.getTime() - BRIDGE_TICKET_RESULT_WINDOW_MS).toISOString();
  const row = db.prepare(
    `SELECT result FROM ${TABLE}
      WHERE user_id = ? AND action = ? AND attempt_id = ? AND result IS NOT NULL AND result_at >= ?
      LIMIT 1`,
  ).get(userId, action, attemptId, cutoff) as { result: string } | undefined;
  if (!row) return { ok: false, code: 'AERO_TICKET_RESULT_NOT_FOUND' };
  try {
    return { ok: true, data: JSON.parse(row.result), attemptId, action };
  } catch {
    return { ok: false, code: 'AERO_TICKET_RESULT_NOT_FOUND' };
  }
}

/** Ticket guardado por attempt, para POST /movements/from-ticket. */
export function bridgeTicketByAttempt(db: Database.Database, attemptId: string): AeroBridgeTicketRow | null {
  const row = db.prepare(`SELECT * FROM ${TABLE} WHERE attempt_id = ?`).get(attemptId) as AeroBridgeTicketRow | undefined;
  return row ?? null;
}
