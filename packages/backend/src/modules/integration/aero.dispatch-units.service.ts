import type Database from 'better-sqlite3';
import { codeKey, operatorKey } from '../massas/massas-reconcile.js';
import {
  notifySalidaPartial,
  syncDispatchNotifications,
} from '../notifications/notifications.service.js';
import type { AeroMovementSide } from './aero.payloads.service.js';

/**
 * Unidades de despacho ERP durables (anti-duplicado por timeout/incertidumbre).
 *
 * El caso que cierra: Masas #546 viajó por Scriptable, el ticket se canjeó, el
 * resultado nunca se guardó (timeout) y el ERP sí grabó el asiento; el reintento
 * inmediato creó un segundo asiento porque el claim vencía y el ticket canjeado
 * sin resultado se purgaba a los 15 minutos. Derivar el estado solo de
 * tickets/claims no alcanza: ambos vencen y se purgan, Android no tiene ticket,
 * un lote parcial mezcla desenlaces por cuerpo y la membresía de un snapshot
 * viejo no se puede reconstruir desde el espejo actual. Por eso la revisión 23
 * guarda una fila durable por cuerpo ERP (grupo de Masas o item de Salida).
 *
 * Ciclo de vida:
 * - `armed`: ticket web emitido y todavía no canjeado. El sobre nunca salió;
 *   no bloquea más allá del claim y muere con el ticket sin canjear.
 * - `uncertain`: ticket canjeado sin resultado cierto, o claim Android (el plan
 *   ya viaja en la respuesta) sin desenlace cierto registrado. Bloquea todo
 *   ticket/claim nuevo que toque la fila hasta verificar el espejo.
 * - `confirmed`: el ERP contestó éxito pero el espejo todavía no lo muestra.
 *   También bloquea el reenvío: reenviar duplicaría; una lectura completa
 *   posterior que no lo encuentra lo pasa a `verified_absent`.
 * - `failed`: rechazo cierto del ERP o viaje que provablemente no escribió.
 *   No bloquea: el reintento es seguro. Aun así, una lectura completa
 *   posterior también lo resuelve contra el espejo, como a las inciertas:
 *   sin asiento pasa a `verified_absent` (la prueba queda persistida en el
 *   servidor, no solo derivada en la sesión del cliente) y con asiento
 *   coincidente a `reconciled`. La lectura debe haber empezado tras el
 *   fallo registrado (`resolved_at`) o ser del mismo viaje.
 * - `reconciled`: una lectura posterior encontró el asiento coincidente.
 *   Terminal, sin reenvío.
 * - `verified_absent`: una lectura completa posterior (día/lado correctos)
 *   no encontró el asiento y ninguno de sus asientos descartados podría ser
 *   el de esta unidad (revisión 25; antes de ella, cualquier descartado del
 *   lado bloqueaba). Reintento seguro.
 *
 * La resolución contra el espejo ocurre al ingerir el snapshot, con la lista
 * exacta de asientos de esa lectura. Una unidad nacida por backfill después
 * de esa lectura se resuelve contra snapshots completos ya guardados: el
 * asiento coincidente tiene que estar en el espejo y la ausencia solo se
 * declara si una lectura completa posterior al intento no lo trajo.
 */

export type AeroDispatchUnitKind = 'massas' | 'salida';
export type AeroDispatchUnitSource = 'bridge_ticket' | 'android_claim' | 'backfill';
export type AeroDispatchUnitStatus =
  | 'armed'
  | 'uncertain'
  | 'confirmed'
  | 'failed'
  | 'reconciled'
  | 'verified_absent';

/** Estados que impiden acuñar un ticket/claim nuevo para la misma fila. */
export const BLOCKING_DISPATCH_UNIT_STATUSES: readonly AeroDispatchUnitStatus[] = [
  'uncertain',
  'confirmed',
  'reconciled',
];

export interface AeroDispatchUnitInput {
  launchIds: readonly number[];
  movementId: number | null;
  itemIds: readonly number[];
  productCode: string;
  /** Unidades que el asiento ERP debe traer (PRO_QTD / 100 del payload). */
  quantity: number;
  /** Nombres con los que el asiento puede nombrar al operario (username y display). */
  operatorNames: readonly string[];
}

export interface AeroDispatchUnitRow {
  id: number;
  attempt_id: string;
  unit_index: number;
  kind: AeroDispatchUnitKind;
  source: AeroDispatchUnitSource;
  user_id: number;
  movement_date: string;
  side: AeroMovementSide;
  launch_ids: string;
  movement_id: number | null;
  item_ids: string;
  product_code: string;
  quantity: number;
  operator_names: string;
  status: AeroDispatchUnitStatus;
  armed_at: string;
  uncertain_since: string | null;
  resolved_at: string | null;
  resolved_snapshot_id: number | null;
  resolved_ent_lan: number | null;
  read_attempt_id: string | null;
  created_at: string;
  updated_at: string;
}

const TABLE = 'aero_dispatch_units';

export function aeroDispatchUnitsTableExists(db: Database.Database): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE) !== undefined
  );
}

function parseIds(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
}

function parseNames(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
      : [];
  } catch {
    return [];
  }
}

export function dispatchUnitLaunchIds(unit: AeroDispatchUnitRow): number[] {
  return parseIds(unit.launch_ids);
}

export function dispatchUnitItemIds(unit: AeroDispatchUnitRow): number[] {
  return parseIds(unit.item_ids);
}

/**
 * Registra las unidades de un viaje. Idempotente por (attempt, índice): un
 * reintento de la misma emisión no duplica filas ni resucita un desenlace.
 */
export function recordDispatchUnits(
  db: Database.Database,
  input: {
    attemptId: string;
    kind: AeroDispatchUnitKind;
    source: AeroDispatchUnitSource;
    userId: number;
    movementDate: string;
    side: AeroMovementSide;
    units: readonly AeroDispatchUnitInput[];
    status: 'armed' | 'uncertain';
    readAttemptId?: string | null;
    now?: Date;
  },
): void {
  if (!aeroDispatchUnitsTableExists(db) || input.units.length === 0) return;
  const now = (input.now ?? new Date()).toISOString();
  const insert = db.prepare(
    `INSERT INTO ${TABLE}
       (attempt_id, unit_index, kind, source, user_id, movement_date, side, launch_ids,
        movement_id, item_ids, product_code, quantity, operator_names, status, armed_at,
        uncertain_since, read_attempt_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attempt_id, unit_index) DO NOTHING`,
  );
  input.units.forEach((unit, index) => {
    insert.run(
      input.attemptId,
      index,
      input.kind,
      input.source,
      input.userId,
      input.movementDate,
      input.side,
      JSON.stringify([...unit.launchIds]),
      unit.movementId,
      JSON.stringify([...unit.itemIds]),
      unit.productCode,
      unit.quantity,
      JSON.stringify([...unit.operatorNames]),
      input.status,
      now,
      input.status === 'uncertain' ? now : null,
      input.readAttemptId ?? null,
      now,
      now,
    );
  });
  // Barrido de notificaciones: un claim Android nace `uncertain`, y ese es
  // exactamente el aviso anti-duplicado C2. Un `armed` web todavía no salió.
  if (input.status === 'uncertain') {
    syncDispatchNotifications(db, [input.attemptId]);
  }
}

/** El ticket se canjeó: el sobre salió y el desenlace ya es incierto hasta el resultado. */
export function markDispatchUnitsRedeemed(
  db: Database.Database,
  attemptId: string | null,
  now: Date = new Date(),
): void {
  if (!attemptId || !aeroDispatchUnitsTableExists(db)) return;
  const nowIso = now.toISOString();
  db.prepare(
    `UPDATE ${TABLE}
        SET status = 'uncertain', uncertain_since = COALESCE(uncertain_since, ?), updated_at = ?
      WHERE attempt_id = ? AND status = 'armed'`,
  ).run(nowIso, nowIso, attemptId);
  syncDispatchNotifications(db, [attemptId]);
}


/**
 * Un ticket web `armed` nunca canjeado no escribió nada. Cuando vence (o el
 * ticket ya fue purgado y pasó una gracia amplia desde el armado), la unidad
 * se resuelve `failed` en vez de quedar huérfana para siempre — caso #557,
 * donde un segundo intento reconcilió el lanzamiento y el primer ticket
 * abandonado quedó `armed` sin ticket. Un ticket canjeado ya no está
 * `armed` (pasa a `uncertain` al canjear), así que esto nunca libera un
 * viaje que pudo haber escrito.
 */
export const ARMED_DISPATCH_GRACE_MS = 15 * 60 * 1000;
export function expireArmedDispatchUnits(db: Database.Database, now: Date = new Date()): number {
  if (!aeroDispatchUnitsTableExists(db)) return 0;
  const nowIso = now.toISOString();
  const graceCutoff = new Date(now.getTime() - ARMED_DISPATCH_GRACE_MS).toISOString();
  const hasTickets = claimTableExists(db, 'aero_bridge_tickets');
  const result = hasTickets
    ? db.prepare(
        `UPDATE ${TABLE} SET status = 'failed', resolved_at = ?, updated_at = ?
          WHERE status = 'armed' AND source = 'bridge_ticket' AND (
            EXISTS (SELECT 1 FROM aero_bridge_tickets t
                     WHERE t.attempt_id = ${TABLE}.attempt_id
                       AND t.used_at IS NULL AND t.expires_at <= ?)
            OR (NOT EXISTS (SELECT 1 FROM aero_bridge_tickets t WHERE t.attempt_id = ${TABLE}.attempt_id)
                AND armed_at <= ?)
          )`,
      ).run(nowIso, nowIso, nowIso, graceCutoff)
    : db.prepare(
        `UPDATE ${TABLE} SET status = 'failed', resolved_at = ?, updated_at = ?
          WHERE status = 'armed' AND source = 'bridge_ticket' AND armed_at <= ?`,
      ).run(nowIso, nowIso, graceCutoff);
  return result.changes;
}


function claimTableExists(db: Database.Database, name: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
  );
}

/**
 * Una unidad resuelta como no grabada (`verified_absent` por lectura completa
 * posterior, o `failed` cierto) libera su claim sin esperar el TTL: el claim
 * se vence en el acto en vez de borrarse, para que el veredicto Salida de ese
 * attempt todavía pueda registrarse contra la fila vencida. Caso Salida #66:
 * deadlock -913 incierto, auto-lectura sin asiento, y el relanzamiento
 * chocaba con el claim vivo hasta los 10 minutos aunque ya estaba verificado
 * que el ERP no grabó.
 */
export function expireDispatchClaimsForResolvedUnits(
  db: Database.Database,
  units: readonly AeroDispatchUnitRow[],
  nowIso: string,
): void {
  for (const unit of units) {
    if (unit.kind === 'massas' && claimTableExists(db, 'massa_launch_dispatches')) {
      const update = db.prepare(
        `UPDATE massa_launch_dispatches SET expires_at = ?
          WHERE launch_id = ? AND attempt_id = ? AND expires_at > ?`,
      );
      for (const launchId of dispatchUnitLaunchIds(unit)) {
        update.run(nowIso, launchId, unit.attempt_id, nowIso);
      }
    }
    if (unit.kind === 'salida' && unit.movement_id !== null && claimTableExists(db, 'salida_movement_dispatches')) {
      db.prepare(
        `UPDATE salida_movement_dispatches SET expires_at = ?
          WHERE movement_id = ? AND attempt_id = ? AND expires_at > ?`,
      ).run(nowIso, unit.movement_id, unit.attempt_id, nowIso);
    }
  }
}

/**
 * ¿El claim vivo puede tomarse para relanzar estas filas sin esperar el TTL?
 * Solo si cada fila pedida tiene unidades y todas resolvieron como no
 * grabadas (`failed`/`verified_absent`): un `armed`/`uncertain`/`confirmed`/
 * `reconciled` en cualquiera lo impide, y sin unidades (claim legacy) no hay
 * prueba de nada y el claim se respeta.
 */
export function dispatchUnitsAllowClaimTakeover(
  db: Database.Database,
  filter: { kind: AeroDispatchUnitKind; launchIds?: readonly number[]; movementId?: number; itemIds?: readonly number[] },
): boolean {
  if (!aeroDispatchUnitsTableExists(db)) return false;
  expireArmedDispatchUnits(db);
  const wantedLaunch = new Set(filter.launchIds ?? []);
  const wantedItems = new Set(filter.itemIds ?? []);
  if (wantedLaunch.size === 0 && wantedItems.size === 0) return false;
  const rows = db
    .prepare(`SELECT * FROM ${TABLE} WHERE kind = ? ORDER BY id ASC`)
    .all(filter.kind) as AeroDispatchUnitRow[];
  const seenLaunch = new Set<number>();
  const seenItems = new Set<number>();
  for (const unit of rows) {
    if (filter.movementId !== undefined && unit.movement_id !== filter.movementId) continue;
    const launchIds = dispatchUnitLaunchIds(unit).filter((id) => wantedLaunch.has(id));
    const itemIds = dispatchUnitItemIds(unit).filter((id) => wantedItems.has(id));
    if (launchIds.length === 0 && itemIds.length === 0) continue;
    if (unit.status !== 'failed' && unit.status !== 'verified_absent') return false;
    for (const id of launchIds) seenLaunch.add(id);
    for (const id of itemIds) seenItems.add(id);
  }
  return seenLaunch.size === wantedLaunch.size && seenItems.size === wantedItems.size;
}

export type DispatchUnitOutcome = 'confirmed' | 'failed' | 'uncertain';

/**
 * Aplica el desenlace cierto/incierto de cada cuerpo de un viaje, en orden.
 * Un desenlace nunca degrada una unidad ya reconciliada/verificada ausente, y
 * un `failed` tardío no pisa un `confirmed`: lo que el ERP aceptó no se
 * des-acepta por un resultado repetido.
 */
export function applyDispatchUnitOutcomes(
  db: Database.Database,
  attemptId: string | null,
  outcomes: readonly DispatchUnitOutcome[],
  now: Date = new Date(),
): void {
  if (!attemptId || !aeroDispatchUnitsTableExists(db)) return;
  const nowIso = now.toISOString();
  const units = db
    .prepare(`SELECT * FROM ${TABLE} WHERE attempt_id = ? ORDER BY unit_index ASC`)
    .all(attemptId) as AeroDispatchUnitRow[];
  const update = db.prepare(
    `UPDATE ${TABLE} SET status = ?, uncertain_since = COALESCE(uncertain_since, ?),
            resolved_at = ?, updated_at = ? WHERE id = ?`,
  );
  const failedUnits: AeroDispatchUnitRow[] = [];
  units.forEach((unit, index) => {
    const outcome = outcomes[index] ?? 'uncertain';
    if (unit.status === 'reconciled' || unit.status === 'verified_absent') return;
    if (unit.status === 'confirmed' && outcome !== 'confirmed') return;
    if (unit.status === 'failed' && outcome === 'uncertain') return;
    const status: AeroDispatchUnitStatus =
      outcome === 'confirmed' ? 'confirmed' : outcome === 'failed' ? 'failed' : 'uncertain';
    update.run(
      status,
      status === 'uncertain' ? nowIso : unit.uncertain_since,
      status === 'uncertain' ? unit.resolved_at : nowIso,
      nowIso,
      unit.id,
    );
    if (status === 'failed') failedUnits.push(unit);
  });
  expireDispatchClaimsForResolvedUnits(db, failedUnits, nowIso);
  syncDispatchNotifications(db, [attemptId]);
}

/**
 * Lee el desenlace por cuerpo del resultado guardado de un ticket Scriptable.
 *
 * `success: true` confirma; `uncertain: true` o un código de timeout/red/
 * ilegible deja incierto; un `success: false` sin marca de incertidumbre es
 * el ERP diciendo que no. Una respuesta ausente o ilegible nunca prueba que
 * no se escribió: incierta.
 */
const UNCERTAIN_RESULT_CODES = new Set([
  'erp_timeout',
  'erp_unreachable',
  'erp_http_error',
  'bridge_unreadable',
  'result_not_stored',
  'result_not_found',
  'wifi_required',
  'timeout',
]);

export function dispatchOutcomesFromTicketResult(
  data: unknown,
  unitCount: number,
): DispatchUnitOutcome[] {
  let launch: unknown = data;
  if (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    'launch' in (data as Record<string, unknown>)
  ) {
    launch = (data as Record<string, unknown>).launch;
  }
  const answers = Array.isArray(launch) ? launch : [launch];
  return Array.from({ length: unitCount }, (_, index) => {
    const answer = answers[index];
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return 'uncertain';
    const record = answer as Record<string, unknown>;
    if (record.success === true) return 'confirmed';
    if (record.uncertain === true) return 'uncertain';
    if (typeof record.code === 'string' && UNCERTAIN_RESULT_CODES.has(record.code)) return 'uncertain';
    if (record.success === false) return 'failed';
    return 'uncertain';
  });
}

export function applyTicketResultToDispatchUnits(
  db: Database.Database,
  ticket: { attempt_id: string | null; action: string },
  data: unknown,
  now: Date = new Date(),
): void {
  if (!ticket.attempt_id || !aeroDispatchUnitsTableExists(db)) return;
  if (ticket.action !== 'entrada' && ticket.action !== 'entrada_lote' && ticket.action !== 'saida') return;
  const count = db
    .prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE attempt_id = ?`)
    .get(ticket.attempt_id) as { n: number };
  if (count.n === 0) return;
  applyDispatchUnitOutcomes(db, ticket.attempt_id, dispatchOutcomesFromTicketResult(data, count.n), now);
}

/**
 * Liberar un claim solo resuelve lo que provablemente no escribió:
 * - unidades Android liberadas por su titular (rechazo definitivo o
 *   cancelación antes de enviar, según el contrato del cliente);
 * - unidades web todavía `armed` (ticket nunca canjeado).
 * Una unidad web ya canjeada queda incierta aunque se libere el claim: el
 * backend no puede distinguir un rechazo del sobre de una escritura grabada.
 */
export function resolveDispatchUnitsOnRelease(
  db: Database.Database,
  input: {
    attemptId: string;
    launchIds?: readonly number[];
    movementId?: number;
    userId: number;
    isAdmin?: boolean;
  },
  now: Date = new Date(),
): void {
  if (!aeroDispatchUnitsTableExists(db)) return;
  const nowIso = now.toISOString();
  const units = db
    .prepare(`SELECT * FROM ${TABLE} WHERE attempt_id = ? ORDER BY unit_index ASC`)
    .all(input.attemptId) as AeroDispatchUnitRow[];
  const update = db.prepare(
    `UPDATE ${TABLE} SET status = 'failed', resolved_at = ?, updated_at = ? WHERE id = ?`,
  );
  for (const unit of units) {
    // El claim puede haber vencido y sido purgado antes de que el titular
    // afirme el rechazo cierto; la unidad sigue siendo suya y solo él (o un
    // Administrador) puede resolverla así.
    if (unit.user_id !== input.userId && input.isAdmin !== true) continue;
    if (unit.status !== 'armed' && unit.status !== 'uncertain') continue;
    if (unit.source === 'bridge_ticket' && unit.status === 'uncertain') continue;
    if (input.launchIds !== undefined) {
      const ids = dispatchUnitLaunchIds(unit);
      if (ids.length === 0 || !ids.every((id) => input.launchIds!.includes(id))) continue;
    }
    if (input.movementId !== undefined && unit.movement_id !== input.movementId) continue;
    update.run(nowIso, nowIso, unit.id);
  }
  syncDispatchNotifications(db, [input.attemptId]);
}

export interface BlockingDispatchUnit {
  unit: AeroDispatchUnitRow;
  launchIds: number[];
  itemIds: number[];
}

/** Unidades que bloquean un reenvío, opcionalmente acotadas a filas/items. */
export function blockingDispatchUnits(
  db: Database.Database,
  filter: { kind: AeroDispatchUnitKind; launchIds?: readonly number[]; movementId?: number; itemIds?: readonly number[] },
): BlockingDispatchUnit[] {
  if (!aeroDispatchUnitsTableExists(db)) return [];
  expireArmedDispatchUnits(db);
  resolveDispatchUnitsFromStoredSnapshots(db, { kind: filter.kind });
  const placeholders = BLOCKING_DISPATCH_UNIT_STATUSES.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE kind = ? AND status IN (${placeholders})
        ORDER BY id ASC`,
    )
    .all(filter.kind, ...BLOCKING_DISPATCH_UNIT_STATUSES) as AeroDispatchUnitRow[];
  return rows
    .map((unit) => ({ unit, launchIds: dispatchUnitLaunchIds(unit), itemIds: dispatchUnitItemIds(unit) }))
    .filter(({ unit, launchIds, itemIds }) => {
      if (filter.launchIds !== undefined && !launchIds.some((id) => filter.launchIds!.includes(id))) {
        return false;
      }
      if (filter.movementId !== undefined && unit.movement_id !== filter.movementId) return false;
      if (filter.itemIds !== undefined && !itemIds.some((id) => filter.itemIds!.includes(id))) {
        return false;
      }
      return true;
    });
}

export interface DispatchSeatLike {
  ent_lan: number;
  product_code: string;
  quantity: number;
  entry_date: string;
  operator_name: string;
  movement_type: 'E' | 'S';
}

function roundUnits(value: number): number {
  return Math.round(Number(value) * 1000) / 1000;
}

function unitMatchesSeat(unit: AeroDispatchUnitRow, seat: DispatchSeatLike): boolean {
  if (seat.movement_type !== unit.side) return false;
  if (String(seat.entry_date).slice(0, 10) !== unit.movement_date) return false;
  if (codeKey(seat.product_code) !== codeKey(unit.product_code)) return false;
  if (roundUnits(seat.quantity) !== roundUnits(unit.quantity)) return false;
  const names = parseNames(unit.operator_names).map(operatorKey);
  return names.includes(operatorKey(seat.operator_name));
}

/**
 * Un asiento que el parser del espejo descartó, con la identidad que se pudo
 * leer de la respuesta cruda (revisión 25, tabla `aero_movement_skipped_seats`).
 *
 * Cada campo es `null` cuando no se pudo leer: el parser valida en orden y el
 * asiento se descarta en el primer campo que falla, pero todos los campos se
 * leen antes de validar, así que un descarte por `PRO_DES` vacío (el patrón
 * conocido, p. ej. ENT_LAN 36813) conserva ENT_LAN, producto, cantidad,
 * operador y fecha. `side` es el lado al que se atribuye el descarte (el del
 * sobre cuando la lectura trae un sobre por lado; si no, el `ENTSAI`
 * declarado; `null` cuando ni eso se puede saber) y `movement_type` es el
 * `ENTSAI` tal cual vino, cuando es legible.
 */
export interface AeroSkippedSeat {
  side: AeroMovementSide | null;
  reason: string;
  ent_lan: number | null;
  product_code: string | null;
  product_desc: string | null;
  quantity: number | null;
  entry_date: string | null;
  operator_name: string | null;
  movement_type: AeroMovementSide | null;
}

/**
 * ¿Podría este asiento descartado ser, en realidad, el asiento de la unidad?
 *
 * Es la imagen especular de `unitMatchesSeat`, campo a campo: un campo
 * legible que difiere de forma definitiva (otro lado, otra fecha, otro
 * producto, otra cantidad, otro operador, otro tipo de movimiento) prueba
 * que el descartado es otro asiento y no bloquea la ausencia de esta
 * unidad; un campo ilegible (`null`) no excluye nada y bloquea. Ante la
 * duda, bloquea: la garantía anti-duplicado no se debilita en ningún caso
 * dudoso.
 */
export function skippedSeatCouldMatchUnit(skip: AeroSkippedSeat, unit: AeroDispatchUnitRow): boolean {
  if (skip.side !== null && skip.side !== unit.side) return false;
  if (skip.movement_type !== null && skip.movement_type !== unit.side) return false;
  if (skip.entry_date !== null && skip.entry_date !== unit.movement_date) return false;
  if (skip.product_code === null) return true;
  if (codeKey(skip.product_code) !== codeKey(unit.product_code)) return false;
  if (skip.quantity === null) return true;
  if (roundUnits(skip.quantity) !== roundUnits(unit.quantity)) return false;
  if (skip.operator_name === null) return true;
  const names = parseNames(unit.operator_names).map(operatorKey);
  return names.includes(operatorKey(skip.operator_name));
}

/**
 * ¿Bloquean los descartados de una lectura la prueba de ausencia de la
 * unidad? `unknownSkipped` cuenta los descartados sin identidad registrada
 * (snapshots anteriores a la revisión 25, o un conteo mayor que las filas
 * guardadas): un solo descartado desconocido bloquea todo, como antes de
 * esta regla.
 */
export function absenceBlockedBySkippedSeats(
  skippedSeats: readonly AeroSkippedSeat[],
  unknownSkipped: number,
  unit: AeroDispatchUnitRow,
): boolean {
  if (unknownSkipped > 0) return true;
  return skippedSeats.some((skip) => skippedSeatCouldMatchUnit(skip, unit));
}


interface StoredSnapshotRow {
  id: number;
  attempt_id: string;
  movement_date: string;
  sides: string;
  skipped_count: number;
  created_at: string;
  source_started_at: string | null;
}

function parseStoredSides(raw: string): AeroMovementSide[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((side): side is AeroMovementSide => side === 'E' || side === 'S')
      : [];
  } catch {
    return [];
  }
}

interface StoredSkippedSeatRow {
  snapshot_id: number;
  side: AeroMovementSide | null;
  reason: string;
  ent_lan: number | null;
  product_code: string | null;
  product_desc: string | null;
  quantity: number | null;
  entry_date: string | null;
  operator_name: string | null;
  movement_type: AeroMovementSide | null;
}

function skippedSeatsTableExists(db: Database.Database): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'aero_movement_skipped_seats'")
      .get() !== undefined
  );
}

/**
 * Los descartados con identidad de cada snapshot guardado (revisión 25).
 * Un snapshot anterior a esa revisión no tiene filas: sus descartados
 * quedan «desconocidos» y bloquean como bloqueaban antes.
 */
function loadSkippedSeatsBySnapshot(db: Database.Database): Map<number, AeroSkippedSeat[]> {
  const bySnapshot = new Map<number, AeroSkippedSeat[]>();
  if (!skippedSeatsTableExists(db)) return bySnapshot;
  const rows = db
    .prepare(
      `SELECT snapshot_id, side, reason, ent_lan, product_code, product_desc, quantity,
              entry_date, operator_name, movement_type
         FROM aero_movement_skipped_seats
        ORDER BY id ASC`,
    )
    .all() as StoredSkippedSeatRow[];
  for (const row of rows) {
    const { snapshot_id: snapshotId, ...skip } = row;
    const list = bySnapshot.get(snapshotId) ?? [];
    list.push(skip);
    bySnapshot.set(snapshotId, list);
  }
  return bySnapshot;
}

/**
 * Resuelve unidades contra snapshots completos que ya estaban guardados
 * cuando la unidad nació (caso Salida #66: las lecturas S completas de las
 * 08:27/08:34 prueban ausencia, pero la unidad incierta nació en el backfill
 * de la revisión 23 y la verificación posterior E+S trajo descartados del
 * lado E). Conservador:
 * - el snapshot es del día/lado de la unidad, empezó después de la
 *   incertidumbre (o del fallo registrado, para las fallidas; o es la
 *   auto-lectura del mismo viaje) y ninguno de sus
 *   asientos descartados podría ser el asiento de esta unidad (regla de la
 *   revisión 25: un descartado de otro producto/cantidad/operador no
 *   bloquea; uno ilegible o coincidente sí, y un snapshot sin identidad de
 *   descartados —anterior a la 25— con descartados bloquea como antes);
 * - si el espejo trae un asiento coincidente no consumido, concilia o, si
 *   ese asiento no vino de un snapshot elegible, no declara ausencia;
 * - sin asiento coincidente en el espejo, la lectura completa posterior
 *   prueba ausencia y el reintento del mismo movimiento es seguro.
 */
export function resolveDispatchUnitsFromStoredSnapshots(
  db: Database.Database,
  filter: { date?: string; kind?: AeroDispatchUnitKind } = {},
): void {
  if (!aeroDispatchUnitsTableExists(db)) return;
  if (!claimTableExists(db, 'aero_movement_snapshots') || !claimTableExists(db, 'aero_movements')) return;

  const units = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE status IN ('uncertain', 'confirmed', 'failed')
          ${filter.date ? 'AND movement_date = ?' : ''}
          ${filter.kind ? 'AND kind = ?' : ''}
        ORDER BY id ASC`,
    )
    .all(...[filter.date, filter.kind].filter((value) => value !== undefined)) as AeroDispatchUnitRow[];
  if (units.length === 0) return;
  const affectedAttempts = [...new Set(units.map((unit) => unit.attempt_id))];

  const snapshots = db
    .prepare(
      `SELECT s.id, s.attempt_id, s.movement_date, s.sides, s.skipped_count, s.created_at,
              COALESCE(t.used_at, r.created_at) AS source_started_at
         FROM aero_movement_snapshots s
         LEFT JOIN aero_bridge_tickets t ON t.id = s.ticket_id
         LEFT JOIN aero_movement_read_attempts r ON r.attempt_id = s.attempt_id
        ORDER BY s.id ASC`,
    )
    .all() as StoredSnapshotRow[];
  if (snapshots.length === 0) return;
  const skippedBySnapshot = loadSkippedSeatsBySnapshot(db);

  const seats = db
    .prepare(
      `SELECT ent_lan, product_code, quantity, entry_date, operator_name, movement_type,
              first_snapshot_id, last_snapshot_id
         FROM aero_movements
        ORDER BY ent_lan, id`,
    )
    .all() as Array<DispatchSeatLike & { first_snapshot_id: number | null; last_snapshot_id: number | null }>;

  const consumed = new Set<string>();
  const reconciled = db
    .prepare(
      `SELECT resolved_ent_lan, product_code FROM ${TABLE}
        WHERE status = 'reconciled' AND resolved_ent_lan IS NOT NULL`,
    )
    .all() as Array<{ resolved_ent_lan: number; product_code: string }>;
  for (const row of reconciled) consumed.add(`${row.resolved_ent_lan}|${codeKey(row.product_code)}`);

  const nowIso = new Date().toISOString();
  const update = db.prepare(
    `UPDATE ${TABLE}
        SET status = ?, resolved_at = ?, resolved_snapshot_id = ?, resolved_ent_lan = ?, updated_at = ?
      WHERE id = ? AND status IN ('uncertain', 'confirmed', 'failed')`,
  );
  const absentUnits: AeroDispatchUnitRow[] = [];

  for (const unit of units) {
    const eligible = snapshots.filter((snapshot) => {
      if (snapshot.movement_date !== unit.movement_date) return false;
      if (!parseStoredSides(snapshot.sides).includes(unit.side)) return false;
      // Regla refinada (revisión 25): el snapshot solo es elegible para
      // esta unidad si ninguno de sus descartados podría ser su asiento.
      // Sin filas de identidad (snapshot anterior a la 25) todo descartado
      // cuenta como desconocido y bloquea, igual que antes.
      const knownSkipped = skippedBySnapshot.get(snapshot.id) ?? [];
      const unknownSkipped = Math.max(0, snapshot.skipped_count - knownSkipped.length);
      if (absenceBlockedBySkippedSeats(knownSkipped, unknownSkipped, unit)) return false;
      if (snapshot.attempt_id === unit.attempt_id || snapshot.attempt_id === unit.read_attempt_id) return true;
      if (snapshot.source_started_at === null) return false;
      // Para una fallida manda el instante en que el rechazo quedó
      // registrado: la lectura debe haber empezado tras el desenlace.
      const since =
        unit.status === 'failed'
          ? (unit.resolved_at ?? unit.uncertain_since ?? unit.armed_at)
          : (unit.uncertain_since ?? unit.armed_at);
      return snapshot.source_started_at >= since;
    });
    if (eligible.length === 0) continue;
    const eligibleIds = new Set(eligible.map((snapshot) => snapshot.id));

    const matching = seats.filter(
      (seat) =>
        unitMatchesSeat(unit, seat) &&
        !consumed.has(`${seat.ent_lan}|${codeKey(seat.product_code)}`),
    );
    // Trazabilidad: solo un asiento visto por primera vez en una lectura
    // elegible puede ser de esta unidad. Que una lectura posterior vuelva a
    // traer un asiento viejo idéntico no lo convierte en el de esta fila
    // (backfill asignó ENT_LAN anteriores a la creación del lanzamiento).
    const seat = matching.find(
      (candidate) => candidate.first_snapshot_id !== null && eligibleIds.has(candidate.first_snapshot_id),
    );
    if (seat) {
      consumed.add(`${seat.ent_lan}|${codeKey(seat.product_code)}`);
      const snapshotId = seat.first_snapshot_id;
      update.run('reconciled', nowIso, snapshotId, seat.ent_lan, nowIso, unit.id);
    } else if (matching.length === 0) {
      update.run('verified_absent', nowIso, eligible[0]!.id, null, nowIso, unit.id);
      absentUnits.push(unit);
    }
    // Un asiento coincidente que no vino de una lectura elegible impide
    // declarar ausencia: queda incierto hasta verificar bien.
  }
  expireDispatchClaimsForResolvedUnits(db, absentUnits, nowIso);
  syncDispatchNotifications(db, affectedAttempts);
}

/**
 * ¿Bloquean los descartados de esta lectura la ausencia de la unidad?
 * Con identidades (revisión 25) manda la regla refinada y los descartados
 * contados sin identidad bloquean como desconocidos; sin identidades se
 * conserva la regla anterior (conteo por lado).
 */
function absenceBlockedForUnit(
  input: { skipped: number; skippedBySide?: Partial<Record<AeroMovementSide, number>>; skippedSeats?: readonly AeroSkippedSeat[] },
  unit: AeroDispatchUnitRow,
): boolean {
  if (input.skippedSeats === undefined) {
    return (input.skippedBySide?.[unit.side] ?? input.skipped) !== 0;
  }
  const unknownSkipped = Math.max(0, input.skipped - input.skippedSeats.length);
  return absenceBlockedBySkippedSeats(input.skippedSeats, unknownSkipped, unit);
}

/**
 * ¿Este asiento ya se había visto en el espejo antes de que la unidad se
 * armara? Entonces es de otro lanzamiento idéntico anterior y no puede
 * liquidar esta unidad, aunque la lectura actual lo vuelva a traer.
 */
function seatFirstSeenBefore(
  db: Database.Database,
  seat: DispatchSeatLike,
  armedAt: string,
  currentSnapshotId: number,
): boolean {
  if (!claimTableExists(db, 'aero_movements') || !claimTableExists(db, 'aero_movement_snapshots')) return false;
  const row = db
    .prepare(
      `SELECT m.first_snapshot_id, s.created_at AS first_at
         FROM aero_movements m
         LEFT JOIN aero_movement_snapshots s ON s.id = m.first_snapshot_id
        WHERE m.movement_date = ? AND m.ent_lan = ? AND m.product_code = ?`,
    )
    .get(seat.entry_date, seat.ent_lan, seat.product_code) as
    | { first_snapshot_id: number | null; first_at: string | null }
    | undefined;
  if (!row || row.first_snapshot_id === null || row.first_snapshot_id === currentSnapshotId) return false;
  return row.first_at !== null && row.first_at < armedAt;
}

/**
 * Resuelve unidades inciertas/confirmadas/fallidas contra una lectura ERP
 * recién ingerida. Solo una lectura posterior al intento prueba algo:
 * - la auto-lectura del mismo viaje (mismo attempt o read-attempt pareado)
 *   se ejecutó después de las escrituras por construcción;
 * - cualquier otra lectura debe haber empezado después de que la unidad se
 *   volvió incierta (`sourceStartedAt`: canje del ticket de lectura o
 *   emisión del read-attempt, nunca la hora de ingestión);
 * - para una unidad fallida manda el instante en que el rechazo quedó
 *   registrado (`resolved_at`): la lectura debe haber empezado tras el
 *   desenlace, o ser del mismo viaje.
 * Con asiento coincidente la unidad se concilia sin reenviar; sin asiento
 * la ausencia solo se declara si ningún descartado de la lectura podría
 * ser el asiento de la unidad (regla refinada de la revisión 25, ver
 * `skippedSeatCouldMatchUnit`): un descartado de otro producto, cantidad u
 * operador no bloquea; uno ilegible en producto o cantidad bloquea todo su
 * lado; y si la lectura trae menos identidades que descartados contados,
 * los que faltan bloquean como desconocidos. Sin `skippedSeats` (llamadas
 * anteriores a la revisión 25) rige la regla vieja: cualquier descartado
 * del lado bloquea la ausencia.
 */
export function resolveDispatchUnitsFromSnapshot(
  db: Database.Database,
  input: {
    snapshotId: number;
    attemptId: string;
    date: string;
    sides: readonly AeroMovementSide[];
    seats: readonly DispatchSeatLike[];
    skipped: number;
    /** Descartados por lado: un ilegible de entrada no invalida la salida. */
    skippedBySide?: Partial<Record<AeroMovementSide, number>>;
    /** Identidad de cada descartado de esta lectura (revisión 25). */
    skippedSeats?: readonly AeroSkippedSeat[];
    sourceStartedAt: string | null;
    now?: Date;
  },
): void {
  if (!aeroDispatchUnitsTableExists(db) || input.sides.length === 0) return;
  const nowIso = (input.now ?? new Date()).toISOString();
  const sidePlaceholders = input.sides.map(() => '?').join(', ');

  // Asientos ya atribuidos a unidades reconciliadas de este día/lado: un
  // asiento es un documento y no puede liquidar dos unidades.
  const consumed = new Set<string>();
  const reconciled = db
    .prepare(
      `SELECT resolved_ent_lan, product_code FROM ${TABLE}
        WHERE movement_date = ? AND side IN (${sidePlaceholders})
          AND status = 'reconciled' AND resolved_ent_lan IS NOT NULL`,
    )
    .all(input.date, ...input.sides) as Array<{ resolved_ent_lan: number; product_code: string }>;
  for (const row of reconciled) consumed.add(`${row.resolved_ent_lan}|${codeKey(row.product_code)}`);

  const units = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE movement_date = ? AND side IN (${sidePlaceholders})
          AND status IN ('uncertain', 'confirmed', 'failed')
        ORDER BY id ASC`,
    )
    .all(input.date, ...input.sides) as AeroDispatchUnitRow[];
  const affectedAttempts = [...new Set(units.map((unit) => unit.attempt_id))];

  const update = db.prepare(
    `UPDATE ${TABLE}
        SET status = ?, resolved_at = ?, resolved_snapshot_id = ?, resolved_ent_lan = ?, updated_at = ?
      WHERE id = ?`,
  );

  const absentUnits: AeroDispatchUnitRow[] = [];
  for (const unit of units) {
    const sameTrip = unit.attempt_id === input.attemptId || unit.read_attempt_id === input.attemptId;
    const startedAfter =
      input.sourceStartedAt !== null &&
      unit.uncertain_since !== null &&
      input.sourceStartedAt >= unit.uncertain_since;
    // Una unidad confirmada sin uncertain_since (éxito directo) se resuelve
    // con cualquier lectura de su propio viaje o posterior a su armado.
    const confirmedAfter =
      unit.status === 'confirmed' &&
      input.sourceStartedAt !== null &&
      input.sourceStartedAt >= unit.armed_at;
    // Una unidad fallida se resuelve con una lectura que empezó tras el
    // rechazo registrado (`resolved_at`), o con la de su propio viaje: el
    // espejo es la verdad y la prueba queda persistida en el servidor.
    const failedAfter =
      unit.status === 'failed' &&
      input.sourceStartedAt !== null &&
      input.sourceStartedAt >= (unit.resolved_at ?? unit.armed_at);
    if (!sameTrip && !startedAfter && !confirmedAfter && !failedAfter) continue;

    const seat = [...input.seats]
      .sort((a, b) => a.ent_lan - b.ent_lan)
      .find(
        (candidate) =>
          unitMatchesSeat(unit, candidate) &&
          !consumed.has(`${candidate.ent_lan}|${codeKey(candidate.product_code)}`) &&
          !seatFirstSeenBefore(db, candidate, unit.armed_at, input.snapshotId),
      );
    if (seat) {
      consumed.add(`${seat.ent_lan}|${codeKey(seat.product_code)}`);
      update.run('reconciled', nowIso, input.snapshotId, seat.ent_lan, nowIso, unit.id);
    } else if (!absenceBlockedForUnit(input, unit)) {
      update.run('verified_absent', nowIso, input.snapshotId, null, nowIso, unit.id);
      absentUnits.push(unit);
    }
    // Con un descartado que podría ser el asiento de la unidad no hay
    // prueba de ausencia: la unidad sigue incierta/confirmada y bloqueada
    // hasta verificar bien.
  }
  expireDispatchClaimsForResolvedUnits(db, absentUnits, nowIso);
  // Esta lectura es el momento en que los inciertos se resuelven (C3/C4).
  syncDispatchNotifications(db, affectedAttempts);
}

/** Estado de despacho por lanzamiento para el DTO de Masas (solo bloqueantes). */
export function massasDispatchStateByLaunch(
  db: Database.Database,
  date: string,
): Map<number, 'uncertain' | 'confirmed' | 'reconciled'> {
  const states = new Map<number, 'uncertain' | 'confirmed' | 'reconciled'>();
  if (!aeroDispatchUnitsTableExists(db)) return states;
  expireArmedDispatchUnits(db);
  const rows = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE kind = 'massas' AND movement_date = ?
          AND status IN ('uncertain', 'confirmed', 'reconciled')
        ORDER BY id ASC`,
    )
    .all(date) as AeroDispatchUnitRow[];
  for (const unit of rows) {
    for (const launchId of dispatchUnitLaunchIds(unit)) {
      const current = states.get(launchId);
      // La incertidumbre manda sobre lo confirmado: es el estado que exige verificar.
      if (current === 'uncertain') continue;
      states.set(launchId, unit.status as 'uncertain' | 'confirmed' | 'reconciled');
    }
  }
  return states;
}

/**
 * Todos los estados de despacho bloqueantes por lanzamiento, sin colapsar a
 * uno solo como el DTO: el bloqueo ERP necesita saber si ALGUNA unidad del
 * lanzamiento ya tiene asiento en el ERP (`confirmed`/`reconciled`), aunque
 * otra unidad del mismo lanzamiento siga incierta.
 */
export function massasDispatchStatusesByLaunch(
  db: Database.Database,
  date: string,
): Map<number, Set<'uncertain' | 'confirmed' | 'reconciled'>> {
  const statuses = new Map<number, Set<'uncertain' | 'confirmed' | 'reconciled'>>();
  if (!aeroDispatchUnitsTableExists(db)) return statuses;
  expireArmedDispatchUnits(db);
  const rows = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE kind = 'massas' AND movement_date = ?
          AND status IN ('uncertain', 'confirmed', 'reconciled')
        ORDER BY id ASC`,
    )
    .all(date) as AeroDispatchUnitRow[];
  for (const unit of rows) {
    for (const launchId of dispatchUnitLaunchIds(unit)) {
      const set = statuses.get(launchId) ?? new Set<'uncertain' | 'confirmed' | 'reconciled'>();
      set.add(unit.status as 'uncertain' | 'confirmed' | 'reconciled');
      statuses.set(launchId, set);
    }
  }
  return statuses;
}

/** Items bloqueados/inciertos por movimiento para el DTO de Salida. */
export function salidaDispatchItemsByMovement(
  db: Database.Database,
  date: string,
): Map<
  number,
  {
    uncertainItemIds: number[];
    blockedItemIds: number[];
    verifiedAbsentItemIds: number[];
    confirmedItemIds: number[];
    reconciledItemIds: number[];
  }
> {
  const byMovement = new Map<
    number,
    {
      uncertainItemIds: number[];
      blockedItemIds: number[];
      verifiedAbsentItemIds: number[];
      confirmedItemIds: number[];
      reconciledItemIds: number[];
    }
  >();
  if (!aeroDispatchUnitsTableExists(db)) return byMovement;
  expireArmedDispatchUnits(db);
  resolveDispatchUnitsFromStoredSnapshots(db, { date, kind: 'salida' });
  const rows = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE kind = 'salida' AND movement_date = ?
          AND status IN ('uncertain', 'confirmed', 'reconciled', 'verified_absent')
        ORDER BY id ASC`,
    )
    .all(date) as AeroDispatchUnitRow[];
  for (const unit of rows) {
    if (unit.movement_id === null) continue;
    const entry =
      byMovement.get(unit.movement_id) ??
      {
        uncertainItemIds: [],
        blockedItemIds: [],
        verifiedAbsentItemIds: [],
        confirmedItemIds: [],
        reconciledItemIds: [],
      };
    for (const itemId of dispatchUnitItemIds(unit)) {
      if (unit.status === 'verified_absent') {
        if (!entry.verifiedAbsentItemIds.includes(itemId)) entry.verifiedAbsentItemIds.push(itemId);
        continue;
      }
      if (!entry.blockedItemIds.includes(itemId)) entry.blockedItemIds.push(itemId);
      if (unit.status === 'uncertain' && !entry.uncertainItemIds.includes(itemId)) {
        entry.uncertainItemIds.push(itemId);
      }
      // Confirmado/conciliado: el asiento ya está en el ERP; el bloqueo de
      // esos items es absoluto (regla de Wilkin, 21/12/2026).
      if (unit.status === 'confirmed' && !entry.confirmedItemIds.includes(itemId)) {
        entry.confirmedItemIds.push(itemId);
      }
      if (unit.status === 'reconciled' && !entry.reconciledItemIds.includes(itemId)) {
        entry.reconciledItemIds.push(itemId);
      }
    }
    byMovement.set(unit.movement_id, entry);
  }
  return byMovement;
}

/** Borra las unidades de un lanzamiento/movimiento retirado con override. */
export function deleteDispatchUnitsFor(
  db: Database.Database,
  filter: { launchId?: number; movementId?: number },
): void {
  if (!aeroDispatchUnitsTableExists(db)) return;
  if (filter.movementId !== undefined) {
    db.prepare(`DELETE FROM ${TABLE} WHERE movement_id = ?`).run(filter.movementId);
  }
  if (filter.launchId !== undefined) {
    const rows = db
      .prepare(`SELECT id, launch_ids FROM ${TABLE} WHERE kind = 'massas'`)
      .all() as Array<{ id: number; launch_ids: string }>;
    const remove = db.prepare(`DELETE FROM ${TABLE} WHERE id = ?`);
    for (const row of rows) {
      if (parseIds(row.launch_ids).includes(filter.launchId)) remove.run(row.id);
    }
  }
}

/**
 * Desenlace por item de un veredicto de Salida (Android/web).
 *
 * El veredicto agregado (`sent`/`partial`/`failed`) no dice qué item de un
 * parcial grabó, rechazó con certeza o quedó incierto por timeout. Con las
 * listas por item, solo el incierto queda bloqueado; sin listas, un `sent`
 * confirma toda la cadena reclamada y un `partial`/`failed` no resuelve
 * nada (fail-closed hasta verificar el espejo o liberar un rechazo cierto).
 */
export function applySalidaItemOutcomes(
  db: Database.Database,
  input: {
    movementId: number;
    status: 'sent' | 'partial' | 'failed';
    sentItemIds?: readonly number[];
    failedItemIds?: readonly number[];
    uncertainItemIds?: readonly number[];
    claimedItemIds: readonly number[];
  },
  now: Date = new Date(),
): void {
  if (!aeroDispatchUnitsTableExists(db)) return;
  const hasLists =
    input.sentItemIds !== undefined ||
    input.failedItemIds !== undefined ||
    input.uncertainItemIds !== undefined;
  const outcomeByItem = new Map<number, DispatchUnitOutcome>();
  if (hasLists) {
    for (const id of input.sentItemIds ?? []) outcomeByItem.set(id, 'confirmed');
    for (const id of input.failedItemIds ?? []) outcomeByItem.set(id, 'failed');
    for (const id of input.uncertainItemIds ?? []) outcomeByItem.set(id, 'uncertain');
  } else if (input.status === 'sent') {
    for (const id of input.claimedItemIds) outcomeByItem.set(id, 'confirmed');
  } else {
    // Sin listas por item no hay desenlace por cuerpo que aplicar
    // (fail-closed), pero el veredicto parcial SÍ es un hecho conocido:
    // el aviso C6 sale de aquí, no del estado de las unidades.
    if (input.status === 'partial') notifySalidaPartial(db, input.movementId);
    return;
  }
  if (outcomeByItem.size === 0) return;

  const nowIso = now.toISOString();
  const units = db
    .prepare(
      `SELECT * FROM ${TABLE}
        WHERE kind = 'salida' AND movement_id = ?
          AND status IN ('armed', 'uncertain', 'confirmed')
        ORDER BY id ASC`,
    )
    .all(input.movementId) as AeroDispatchUnitRow[];
  const update = db.prepare(
    `UPDATE ${TABLE} SET status = ?, uncertain_since = COALESCE(uncertain_since, ?),
            resolved_at = ?, updated_at = ? WHERE id = ?`,
  );
  const failedUnits: AeroDispatchUnitRow[] = [];
  for (const unit of units) {
    const outcomes = dispatchUnitItemIds(unit)
      .map((id) => outcomeByItem.get(id))
      .filter((outcome): outcome is DispatchUnitOutcome => outcome !== undefined);
    if (outcomes.length === 0) continue;
    // Una unidad de Salida es un item; si alguna vez agrupara, la
    // incertidumbre manda sobre el resto.
    const outcome = outcomes.includes('uncertain')
      ? 'uncertain'
      : outcomes.includes('confirmed')
        ? 'confirmed'
        : 'failed';
    if (unit.status === 'confirmed' && outcome !== 'confirmed') continue;
    const status: AeroDispatchUnitStatus =
      outcome === 'confirmed' ? 'confirmed' : outcome === 'failed' ? 'failed' : 'uncertain';
    update.run(
      status,
      status === 'uncertain' ? nowIso : unit.uncertain_since,
      status === 'uncertain' ? unit.resolved_at : nowIso,
      nowIso,
      unit.id,
    );
    if (status === 'failed') failedUnits.push(unit);
  }
  expireDispatchClaimsForResolvedUnits(db, failedUnits, nowIso);
  if (input.status === 'partial') notifySalidaPartial(db, input.movementId);
  syncDispatchNotifications(
    db,
    units.map((unit) => unit.attempt_id),
  );
}
