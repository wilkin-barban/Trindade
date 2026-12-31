import type Database from 'better-sqlite3';
import { existsSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { aeroMovementsTableExists, listAeroMovements } from '../integration/aero.movements.service.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { findSalidaProduct } from './salida.catalog.js';
import { reconcileSalidaMovement } from './salida-reconcile.js';
import {
  deleteDispatchUnitsFor,
  salidaDispatchItemsByMovement,
} from '../integration/aero.dispatch-units.service.js';
import {
  assertErpUnlocked,
  auditErpLockOverride,
  erpLockSummary,
  type ErpLockReason,
} from '../erp-lock/erp-lock.service.js';
import type {
  SalidaHistoryDay,
  SalidaItem,
  SalidaItemInput,
  SalidaMovement,
  SalidaPhoto,
} from './salida.schema.js';

/**
 * The salida (baixa) rules: what a movement is, how it is read back, and how its photos are kept.
 *
 * Every read here is read-only by construction -- there is no update and no delete of a movement, in this
 * module or anywhere else, because a baixa that already left the plant is a record of what happened and not
 * a draft. The only writes are the launch and the optional photos that belong to it.
 */

/** Raised when a movement already holds its three photos: the route turns it into a 409. */
export class SalidaPhotoLimitError extends Error {
  constructor() {
    super('Limite de 3 fotos por movimento atingido.');
    this.name = 'SalidaPhotoLimitError';
  }
}

/** A movement carries at most three photos. Without photos it is still a valid movement. */
export const MAX_SALIDA_PHOTOS = 3;

/**
 * How long a salida photo is kept, in days.
 *
 * Longer than the reports window because this file is the evidence of an exit that already reached the ERP; the
 * value is the fallback for callers that do not pass the configured one (`SALIDA_PHOTO_RETENTION_DAYS`).
 */
export const DEFAULT_SALIDA_PHOTO_RETENTION_DAYS = 90;

/** How long a photo's public token is. Long enough that guessing it is not a way to read the plant's photos. */
const PUBLIC_TOKEN_BYTES = 16;

interface MovementRow {
  id: number;
  movement_date: string;
  user_id: number | null;
  created_at: string;
  username: string;
  display_name: string;
  erp_status: 'sent' | 'partial' | 'failed' | null;
  erp_message: string | null;
  erp_sent_at: string | null;
}

interface ItemRow {
  id: number;
  movement_id: number;
  product_code: string;
  product_name: string;
  block: SalidaItem['block'];
  quantity: number;
  position: number;
}

/** A stored photo as the table keeps it, which is what serving its bytes needs. */
export interface SalidaPhotoRow {
  id: number;
  movement_id: number;
  file_path: string;
  file_size: number;
  mime_type: string;
  public_token: string | null;
  created_at: string;
}

const PHOTO_COLUMNS = 'id, movement_id, file_path, file_size, mime_type, public_token, created_at';

/** The authenticated route of one photo, which is what the movement card draws from. */
function photoUrl(photoId: number): string {
  return `/api/salida/photos/${photoId}`;
}

/**
 * The tokenised route of one photo.
 *
 * It is built from the deployment's public origin because the link is meant to be handed to somebody without
 * a session -- that is the whole point of the token -- and a relative path is useless in a share sheet.
 */
function photoPublicUrl(token: string, publicBaseUrl?: string): string {
  const path = `/api/salida/photos/public/${token}`;
  return publicBaseUrl ? `${publicBaseUrl.replace(/\/+$/, '')}${path}` : path;
}

function toSalidaPhoto(row: SalidaPhotoRow, publicBaseUrl?: string): SalidaPhoto {
  return {
    id: row.id,
    file_path: row.file_path,
    file_size: row.file_size,
    mime_type: row.mime_type,
    url: photoUrl(row.id),
    publicUrl: photoPublicUrl(row.public_token ?? '', publicBaseUrl),
    created_at: row.created_at,
  };
}

function readPhotoRow(db: Database.Database, where: string, value: string | number): SalidaPhotoRow | null {
  const row = db.prepare(`SELECT ${PHOTO_COLUMNS} FROM salida_photos WHERE ${where} = ?`).get(value) as
    | SalidaPhotoRow
    | undefined;
  return row ?? null;
}

/** Whether the movement exists, which the photo routes ask before answering 404 or a count. */
/**
 * Quién lanzó el movimiento, o null cuando no existe.
 *
 * Las fotos son del movimiento y de quien lo lanzó: un asiento que vino del ERP, o el de otro operario, se lee y
 * no se toca. Las rutas preguntan esto antes de aceptar una foto o de borrarla.
 */
export function salidaMovementOwnerId(db: Database.Database, movementId: number): number | null {
  const row = db.prepare('SELECT user_id AS owner FROM salida_movements WHERE id = ?').get(movementId) as
    | { owner: number | null }
    | undefined;
  if (!row || row.owner === null || row.owner === undefined) return null;
  return Number(row.owner);
}

/** Día de planta al que pertenece el movimiento: una foto sólo se adjunta o se borra dentro de su día. */
export function salidaMovementDate(db: Database.Database, movementId: number): string | null {
  const row = db.prepare('SELECT movement_date FROM salida_movements WHERE id = ?').get(movementId) as
    | { movement_date: string }
    | undefined;
  return row?.movement_date ?? null;
}

export function salidaMovementExists(db: Database.Database, movementId: number): boolean {
  const row = db.prepare('SELECT 1 AS present FROM salida_movements WHERE id = ?').get(movementId);
  return row !== undefined;
}

function seatsForDate(db: Database.Database, date: string) {
  // The mirror is created by `db:migrate`, never at startup, so a deployment can be serving before an
  // operator migrates. Asking first turns that into "nothing reconciled yet" instead of a SQL error on a
  // screen that is only trying to draw a card.
  if (!aeroMovementsTableExists(db)) return [];
  return listAeroMovements(db, date);
}

/**
 * One day of movements, projected whole: the header, its ordered items, its photos and the reconciliation
 * against the ERP's own seats of that day.
 *
 * The reconciliation is computed on every read and never stored, for the same reason Masas does it that way:
 * the seats belong to the company and can arrive hours after the baixa, so a stored verdict would tell the
 * operator "Pendente" forever on a movement the plant already recorded.
 */
function readMovementsOfDate(
  db: Database.Database,
  date: string,
  publicBaseUrl?: string,
  seats = seatsForDate(db, date),
  consumedSeats = new Set<number>(),
): SalidaMovement[] {
  const movements = db
    .prepare(
      `SELECT m.id, m.movement_date, m.user_id, m.created_at, COALESCE(u.username, m.user_name_snapshot) AS username, COALESCE(u.display_name, m.user_name_snapshot) AS display_name,
              m.erp_status, m.erp_message, m.erp_sent_at
         FROM salida_movements m
         LEFT JOIN users u ON u.id = m.user_id
        WHERE m.movement_date = ?
        ORDER BY m.id ASC`,
    )
    .all(date) as MovementRow[];
  if (movements.length === 0) return [];

  const ids = movements.map((movement) => movement.id);
  const placeholders = ids.map(() => '?').join(', ');
  const itemRows = db
    .prepare(
      `SELECT id, movement_id, product_code, product_name, block, quantity, position
         FROM salida_movement_items
        WHERE movement_id IN (${placeholders})
        ORDER BY movement_id ASC, position ASC`,
    )
    .all(...ids) as ItemRow[];
  const photoRows = db
    .prepare(
      `SELECT ${PHOTO_COLUMNS}
         FROM salida_photos
        WHERE movement_id IN (${placeholders})
        ORDER BY movement_id ASC, id ASC`,
    )
    .all(...ids) as SalidaPhotoRow[];

  const itemsByMovement = new Map<number, SalidaItem[]>();
  for (const { movement_id: movementId, ...item } of itemRows) {
    const list = itemsByMovement.get(movementId);
    if (list) list.push(item);
    else itemsByMovement.set(movementId, [item]);
  }

  const photosByMovement = new Map<number, SalidaPhoto[]>();
  for (const row of photoRows) {
    const photo = toSalidaPhoto(row, publicBaseUrl);
    const list = photosByMovement.get(row.movement_id);
    if (list) list.push(photo);
    else photosByMovement.set(row.movement_id, [photo]);
  }

  const dispatchItems = salidaDispatchItemsByMovement(db, date);
  const nowIso = new Date().toISOString();
  const activeClaims = new Set(
    (
      db
        .prepare(
          `SELECT movement_id, expires_at
             FROM salida_movement_dispatches
            WHERE movement_id IN (${placeholders})`,
        )
        .all(...ids) as { movement_id: number; expires_at: string }[]
    )
      .filter((claim) => claim.expires_at > nowIso)
      .map((claim) => claim.movement_id),
  );
  // One set for the whole day: seats are spent in oldest launch order and may also be inspected by ERP-only reads.
  return movements.map((movement) => {
    const items = itemsByMovement.get(movement.id) ?? [];
    // The reconciliation's own vocabulary is the rule's (`entLans`, `matchedItemIds`); the wire keeps the
    // Spanish snake_case the rest of this module answers with, so the projection is explicit.
    const reconciliation = reconcileSalidaMovement({
      date: movement.movement_date,
      // A baixa answers to both names the account has, because the seat carries the name the operator
      // typed on the tablet and not necessarily the login they use here.
      operatorNames: [movement.username, movement.display_name],
      items: items.map((item) => ({
        id: item.id,
        product_code: item.product_code,
        quantity: item.quantity,
      })),
      seats,
      consumedSeats,
    });

    const erp = movement.erp_status
      ? {
          status: movement.erp_status,
          message: movement.erp_message ?? null,
          sentAt: movement.erp_sent_at ?? '',
        }
      : null;
    const dispatch = dispatchItems.get(movement.id);
    const lockReasons: ErpLockReason[] = [];
    if (activeClaims.has(movement.id)) lockReasons.push('claim-active');
    if (movement.erp_status === 'sent') lockReasons.push('erp-sent');
    if (movement.erp_status === 'partial') lockReasons.push('erp-partial');
    if ((dispatch?.uncertainItemIds.length ?? 0) > 0) lockReasons.push('erp-uncertain');
    if ((dispatch?.confirmedItemIds.length ?? 0) > 0) lockReasons.push('erp-confirmed');
    if ((dispatch?.reconciledItemIds.length ?? 0) > 0) lockReasons.push('reconciled');
    if (reconciliation.status === 'reconciled' && !lockReasons.includes('reconciled')) {
      lockReasons.push('reconciled');
    }
    if (reconciliation.status === 'partial') lockReasons.push('reconciled-partial');

    return {
      id: movement.id,
      movement_date: movement.movement_date,
      user_id: movement.user_id,
      username: movement.username,
      display_name: movement.display_name,
      created_at: movement.created_at,
      items,
      photos: photosByMovement.get(movement.id) ?? [],
      total_units: items.reduce((sum, item) => sum + item.quantity, 0),
      reconciliation: {
        status: reconciliation.status,
        ent_lans: reconciliation.entLans,
        matched_item_ids: reconciliation.matchedItemIds,
      },
      erp,
      erp_uncertain_item_ids: dispatchItems.get(movement.id)?.uncertainItemIds ?? [],
      erp_blocked_item_ids: dispatchItems.get(movement.id)?.blockedItemIds ?? [],
      erp_verified_absent_item_ids: dispatchItems.get(movement.id)?.verifiedAbsentItemIds ?? [],
      lock: erpLockSummary(lockReasons),
    };
  });
}

/** The movements of one plant day, oldest launch first. */
export function listSalidaMovements(
  db: Database.Database,
  input: { date: string; publicBaseUrl?: string },
): SalidaMovement[] {
  return readMovementsOfDate(db, input.date, input.publicBaseUrl);
}

/** One movement by id, or `null` when it does not exist. */
export function readSalidaMovement(
  db: Database.Database,
  movementId: number,
  publicBaseUrl?: string,
): SalidaMovement | null {
  const row = db.prepare('SELECT movement_date FROM salida_movements WHERE id = ?').get(movementId) as
    | { movement_date: string }
    | undefined;
  if (!row) return null;
  return readMovementsOfDate(db, row.movement_date, publicBaseUrl).find(({ id }) => id === movementId) ?? null;
}

/**
 * Persist the ERP transmission verdict of a movement.
 *
 * Sets erp_status, erp_message, and erp_sent_at. Idempotent: relaunching overwrites with the newer verdict.
 * Returns the updated movement, or null when the movement does not exist.
 */
/** El veredicto que el ERP dejó sobre este movimiento, o null si todavía no viajó. */
export function salidaMovementErpStatus(
  db: Database.Database,
  movementId: number,
): 'sent' | 'partial' | 'failed' | null {
  const row = db.prepare('SELECT erp_status FROM salida_movements WHERE id = ?').get(movementId) as
    | { erp_status: 'sent' | 'partial' | 'failed' | null }
    | undefined;
  return row?.erp_status ?? null;
}

export function recordSalidaErpResult(
  db: Database.Database,
  input: {
    movementId: number;
    status: 'sent' | 'partial' | 'failed';
    message?: string | null;
    sentAt?: string;
    publicBaseUrl?: string;
  },
): SalidaMovement | null {
  if (!salidaMovementExists(db, input.movementId)) return null;

  const sentAt = input.sentAt ?? new Date().toISOString();
  const message = input.message ?? null;

  db.prepare(
    `UPDATE salida_movements
        SET erp_status = ?, erp_message = ?, erp_sent_at = ?
      WHERE id = ?`,
  ).run(input.status, message, sentAt, input.movementId);

  return readSalidaMovement(db, input.movementId, input.publicBaseUrl);
}

/**
 * Persist one launch: the header, then every item with the position the operator typed it in.
 *
 * Both writes are one immediate transaction, so a failure half way leaves no header pointing at nothing and
 * no items belonging to no movement. The date is the plant's today and the operator is the session; neither
 * is a field of the request, which is what keeps a client from backdating a baixa. The product's name and
 * block are copied into the item, so renaming the catalogue tomorrow cannot rewrite what was launched today.
 */
export function createSalidaMovement(
  db: Database.Database,
  input: { items: readonly SalidaItemInput[]; userId: number; date?: string; publicBaseUrl?: string },
): SalidaMovement {
  const movementDate = input.date ?? getSaoPauloDateString();
  const createdAt = new Date().toISOString();

  const movementId = db.transaction(() => {
    const inserted = db
      .prepare('INSERT INTO salida_movements (movement_date, user_id, created_at) VALUES (?, ?, ?)')
      .run(movementDate, input.userId, createdAt);
    const id = Number(inserted.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    input.items.forEach((item, position) => {
      const product = findSalidaProduct(item.code);
      if (!product) throw new Error(`unknown product: ${item.code}`);
      insertItem.run(id, product.code, product.name, product.block, item.quantity, position);
    });

    return id;
  }).immediate();

  const movement = readSalidaMovement(db, movementId, input.publicBaseUrl);
  if (!movement) throw new Error(`the movement ${movementId} vanished while it was being written`);
  return movement;
}

/**
 * The days that carry movements, newest first, each with its total and the movements themselves.
 *
 * A day is a day of launches, not a calendar day: only dates with something in them answer, which is what the
 * history chips need in order to offer "hoy / ayer / 7 días" without inventing an empty row per day.
 */
/**
 * Los días con bajas, del más nuevo al más viejo.
 *
 * `days` acota cuántos días **con datos** se construyen, no una ventana de calendario: cada día cuesta tres consultas
 * más la conciliación, y la pantalla muestra uno. Un día sin movimientos no aparece ni ocupa lugar. Sin el parámetro
 * se mantiene el comportamiento de siempre -- la lista completa -- para los clientes que ya lo consumían así.
 */
export function salidaHistory(
  db: Database.Database,
  input: { publicBaseUrl?: string; days?: number } = {},
): SalidaHistoryDay[] {
  const limit = input.days !== undefined && input.days > 0 ? input.days : null;
  const days = (
    limit === null
      ? db
          .prepare('SELECT DISTINCT movement_date AS date FROM salida_movements ORDER BY movement_date DESC')
          .all()
      : db
          .prepare(
            'SELECT DISTINCT movement_date AS date FROM salida_movements ORDER BY movement_date DESC LIMIT ?',
          )
          .all(limit)
  ) as { date: string }[];

  return days.map(({ date }) => {
    const movements = readMovementsOfDate(db, date, input.publicBaseUrl);
    return {
      date,
      total_units: movements.reduce((sum, movement) => sum + movement.total_units, 0),
      movements,
    };
  });
}

// --------------- Photos ---------------

export function countSalidaPhotos(db: Database.Database, movementId: number): number {
  return (
    db.prepare('SELECT COUNT(*) AS count FROM salida_photos WHERE movement_id = ?').get(movementId) as {
      count: number;
    }
  ).count;
}

export function listSalidaPhotos(
  db: Database.Database,
  movementId: number,
  publicBaseUrl?: string,
): SalidaPhoto[] {
  const rows = db
    .prepare(`SELECT ${PHOTO_COLUMNS} FROM salida_photos WHERE movement_id = ? ORDER BY id ASC`)
    .all(movementId) as SalidaPhotoRow[];
  return rows.map((row) => toSalidaPhoto(row, publicBaseUrl));
}

/**
 * Store one already-written photo's metadata.
 *
 * The token is minted here and never handed to the caller as a credential: it is only ever a path, and the
 * bytes are answered to whoever holds it. That is the same trade the reports module makes, and it is why the
 * path cannot be guessed from the movement.
 */
export function saveSalidaPhoto(
  db: Database.Database,
  input: { movementId: number; filePath: string; fileSize: number; mimeType: string; publicBaseUrl?: string },
): SalidaPhoto {
  const token = randomBytes(PUBLIC_TOKEN_BYTES).toString('hex');
  // The count and the insert are one transaction: the route counts before writing the bytes, and an await sits
  // between that count and this call, so two uploads of the same movement could both pass it. Here they cannot.
  const insert = db.transaction(() => {
    if (countSalidaPhotos(db, input.movementId) >= MAX_SALIDA_PHOTOS) throw new SalidaPhotoLimitError();
    return Number(
      db
        .prepare(
          `INSERT INTO salida_photos (movement_id, file_path, file_size, mime_type, public_token, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(input.movementId, input.filePath, input.fileSize, input.mimeType, token, new Date().toISOString())
        .lastInsertRowid,
    );
  });

  const row = readPhotoRow(db, 'id', insert());
  if (!row) throw new Error('the photo vanished while it was being written');
  return toSalidaPhoto(row, input.publicBaseUrl);
}

/** The stored photo by id, with the columns serving its bytes needs. */
export function getSalidaPhotoById(db: Database.Database, photoId: number): SalidaPhotoRow | null {
  return readPhotoRow(db, 'id', photoId);
}

/** The stored photo behind a public token, which is the credential of the unauthenticated route. */
export function getSalidaPhotoByPublicToken(db: Database.Database, token: string): SalidaPhotoRow | null {
  return readPhotoRow(db, 'public_token', token);
}

/** Remove the row and answer what it described, so the caller can delete the file as best it can. */
/**
 * Borra un movimiento que el ERP todavía no confirmó.
 *
 * El asiento del ERP manda sobre lo que Trindade registró: con claim activo, veredicto `sent`/`partial` o
 * conciliación por espejo el movimiento está bloqueado (`erp.locked`) y borrarlo dejaría dos libros contando
 * cosas distintas; solo el override auditado de un Administrador lo sortea. Mientras el veredicto sea nulo o
 * `failed` y no haya claim ni asientos, en cambio, es un borrador local y su dueño puede retirarlo.
 *
 * Devuelve los archivos de foto que quedaron sin fila para que la ruta los borre. En este repo no hay cola local de
 * envíos: si el día la agrega, se limpia acá.
 */
/**
 * Causas por las que un movimiento ya tocó el ERP y no se borra sin override
 * de Administrador (Fase 3, 8A). Las fotos visuales no usan este bloqueo: no
 * forman parte del ERP y se anexan/quitan tras conciliar (Fase 4).
 * - `claim-active`: un viaje de despacho está en curso (claim sin vencer).
 * - `erp-sent` / `erp-partial`: el veredicto registrado del viaje. Causas
 *   ABSOLUTAS desde la ampliación de Wilkin (21/12/2026): el ERP ya aceptó
 *   todo o parte del movimiento, aunque ninguna unidad ni el espejo lo
 *   prueben todavía por separado.
 * - `reconciled` / `reconciled-partial`: el espejo del día ya trae asientos de
 *   salida que describen todos o algunos items. La conciliación se lee del día
 *   entero, en orden, para que un asiento no liquide dos bajas idénticas.
 * - `erp-confirmed`: alguna unidad de despacho del movimiento quedó
 *   confirmada por el ERP (o conciliada, que además suma `reconciled`): el
 *   asiento ya está grabado en la empresa aunque el espejo no lo muestre.
 *
 * `reconciled`, `reconciled-partial`, `erp-confirmed`, `erp-sent` y
 * `erp-partial` son causas ABSOLUTAS (regla de Wilkin, 21/12/2026, con su
 * ampliación): con el asiento presente en el ERP no hay override que valga.
 * Solo `claim-active` y `erp-uncertain` conservan el override auditado.
 * Un veredicto `failed` sin asientos no bloquea: es un borrador que no llegó.
 */
export function salidaMovementLockReasons(
  db: Database.Database,
  movementId: number,
  now: Date = new Date(),
): ErpLockReason[] {
  const row = db
    .prepare('SELECT movement_date, erp_status FROM salida_movements WHERE id = ?')
    .get(movementId) as { movement_date: string; erp_status: string | null } | undefined;
  if (!row) return [];

  const reasons: ErpLockReason[] = [];
  const claim = db
    .prepare('SELECT expires_at FROM salida_movement_dispatches WHERE movement_id = ?')
    .get(movementId) as { expires_at: string } | undefined;
  if (claim && claim.expires_at > now.toISOString()) reasons.push('claim-active');
  if (row.erp_status === 'sent') reasons.push('erp-sent');
  if (row.erp_status === 'partial') reasons.push('erp-partial');
  const dispatchItems = salidaDispatchItemsByMovement(db, row.movement_date).get(movementId);
  if ((dispatchItems?.uncertainItemIds.length ?? 0) > 0) reasons.push('erp-uncertain');
  if ((dispatchItems?.confirmedItemIds.length ?? 0) > 0) reasons.push('erp-confirmed');
  if ((dispatchItems?.reconciledItemIds.length ?? 0) > 0) reasons.push('reconciled');

  const movement = listSalidaMovements(db, { date: row.movement_date }).find(({ id }) => id === movementId);
  if (movement?.reconciliation.status === 'reconciled' && !reasons.includes('reconciled')) {
    reasons.push('reconciled');
  }
  if (movement?.reconciliation.status === 'partial') reasons.push('reconciled-partial');
  return reasons;
}

export function deleteSalidaMovement(
  db: Database.Database,
  params: {
    id: number;
    userId: number;
    userRole?: string;
    /** Override de Administrador ya validado por la ruta; solo sortea el bloqueo ERP. */
    override?: { reason: string } | null;
    ipAddress?: string;
  },
): { photos: string[] } {
  const row = db
    .prepare('SELECT id, user_id AS owner, erp_status FROM salida_movements WHERE id = ?')
    .get(params.id) as { id: number; owner: number; erp_status: string | null } | undefined;

  if (!row) {
    const err = new Error('Movimento não encontrado');
    (err as unknown as { code: string }).code = 'NOT_FOUND';
    throw err;
  }

  const isAdmin = params.userRole === 'Administrador';
  if (Number(row.owner) !== params.userId && !isAdmin) {
    const err = new Error('Este movimento pertence a outro operário');
    (err as unknown as { code: string }).code = 'NOT_OWNER';
    throw err;
  }

  const lockReasons = salidaMovementLockReasons(db, params.id);
  const { bypassed } = assertErpUnlocked(lockReasons, params.override ?? null);

  const photos = (db.prepare('SELECT file_path FROM salida_photos WHERE movement_id = ?').all(params.id) as
    | { file_path: string }[]
    | []).map((photo) => photo.file_path);

  db.transaction(() => {
    db.prepare('DELETE FROM salida_photos WHERE movement_id = ?').run(params.id);
    db.prepare('DELETE FROM salida_movement_items WHERE movement_id = ?').run(params.id);
    // El claim muere con el movimiento aunque la conexión no tenga FK activas.
    db.prepare('DELETE FROM salida_movement_dispatches WHERE movement_id = ?').run(params.id);
    deleteDispatchUnitsFor(db, { movementId: params.id });
    db.prepare('DELETE FROM salida_movements WHERE id = ?').run(params.id);
    if (bypassed && params.override) {
      auditErpLockOverride(db, {
        userId: params.userId,
        entityType: 'salida_movement',
        entityId: params.id,
        operation: 'delete',
        reason: params.override.reason,
        lockReasons,
        ipAddress: params.ipAddress,
      });
    }
  }).immediate();

  return { photos };
}

export function deleteSalidaPhoto(db: Database.Database, photoId: number): SalidaPhotoRow | null {
  const row = readPhotoRow(db, 'id', photoId);
  if (!row) return null;
  db.prepare('DELETE FROM salida_photos WHERE id = ?').run(photoId);
  return row;
}

/**
 * Delete the photos that fell out of the retention window: the row and the file, together.
 *
 * The window is checked once, by the query, and every row it returns is evicted whole. `julianday` parses the
 * column instead of comparing it as text, because this module writes full ISO instants (`...T...Z`) while SQLite's
 * own `datetime()` writes a space-separated one; a textual comparison would age one of them wrongly. A file that is
 * already gone is not an error -- the row still goes -- so a second run deletes nothing and answers `deleted: 0`.
 *
 * Mirrors `cleanupExpiredPhotos` in the reports module on purpose: one shape for both attachments, so an operator
 * reading either cleanup reads the same thing.
 */
export function cleanupExpiredSalidaPhotos(
  db: Database.Database,
  photosDir: string,
  retentionDays = DEFAULT_SALIDA_PHOTO_RETENTION_DAYS,
): { deleted: number; errors: number } {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const expired = db
    .prepare(
      `SELECT ${PHOTO_COLUMNS} FROM salida_photos WHERE julianday(created_at) < julianday(?)`,
    )
    .all(cutoff) as SalidaPhotoRow[];

  let deleted = 0;
  let errors = 0;
  const deleteRow = db.prepare('DELETE FROM salida_photos WHERE id = ?');
  for (const photo of expired) {
    // The paths this module writes are a bare file name, but the row is data: a `..` in it would make the cleanup
    // unlink a file outside the photos directory. Anything that is not a plain name is refused and left for a human.
    if (photo.file_path !== basename(photo.file_path)) {
      errors += 1;
      continue;
    }
    const filePath = join(photosDir, photo.file_path);
    try {
      if (existsSync(filePath)) unlinkSync(filePath);
      deleteRow.run(photo.id);
      deleted += 1;
    } catch {
      errors += 1;
    }
  }
  return { deleted, errors };
}
